"""Kinder Pipeline 的 AutoPhOT 執行檔：用 AutoPhOT 自己的 Python 跑（app/services/pipeline/autophot.py 呼叫），
AutoPhOT 的資料夾由環境變數 AUTOPHOT_DIR 給（沒給就用工作目錄），工作目錄是工作區。不要用 Kinder 的 .venv。

  python autophot_web_run.py <工作區資料夾>
工作區的 target.json 是網頁存的設定；跑完把輸出位置寫進 result.json，結束碼寫進 exit.json
（網頁有好幾個 gunicorn worker，靠這個檔案知道這次是成功還是失敗）。
AutoPhOT 碰到不認得的望遠鏡、濾鏡會用 input() 問，網頁把回答從 stdin（工作區裡的 FIFO）送進來。
"""
import json
import os
import re
import sys
import time
from pathlib import Path


def deep_merge(base, extra):
    for k, v in (extra or {}).items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            deep_merge(base[k], v)
        else:
            base[k] = v
    return base


def parse_coord(ra, dec):
    """度數或六十進位（12:34:56.7 / 12h34m56.7s）→ 度數；沒填 → (None, None)。"""
    ra, dec = str(ra or '').strip(), str(dec or '').strip()
    if not ra and not dec:
        return None, None
    try:
        return float(ra), float(dec)
    except ValueError:
        from astropy import units as u
        from astropy.coordinates import SkyCoord
        c = SkyCoord(ra, dec, unit=(u.hourangle, u.deg))
        # 一定要是 Python float：numpy 數值會被 AutoPhOT 存進 input.yaml 變成 !!python/object 標記，它自己的 safe_load 讀不回來
        return float(c.ra.deg), float(c.dec.deg)


FITS_EXT = ('.fits', '.fit', '.fts', '.fits.fz', '.fits.gz')


def _band_key(filt):
    """'up_Astrodon_2018' / 'rp' / 'R' → 'u' / 'r' / 'r': the letter the stack_size map is keyed by."""
    m = re.match(r'\s*([A-Za-z])', filt or '')
    return m.group(1).lower() if m else ''


def group_frames(entries, sizes=None, gap_min=30.0):
    """[(rel, filter, night, mjd)] → {(filter, night, tag): [rel…]} in time order.

    Without sizes: one group per filter and night (tag ''), the old behaviour. With sizes ({band: n, '*': n}, n ≥ 1):
    a filter's frames of the night are split into visits (a gap of more than gap_min minutes between two of its frames)
    and each visit into runs of n frames in time order; a remainder shorter than n joins the run before it in the
    same visit (u ×5 in one visit with n=2 → 2 + 3). Groups of one frame are measured as they are. A band with n = 0
    (or missing, with no '*') is stacked over the whole night as before. tag = the UT time of the group's first frame."""
    by = {}
    for rel, filt, night, mjd in entries:
        by.setdefault((filt, night), []).append((mjd if mjd is not None else float('inf'), rel))
    out = {}
    for (filt, night), items in sorted(by.items()):
        items.sort()
        n = int((sizes or {}).get(_band_key(filt), (sizes or {}).get('*', 0)) or 0) if sizes else 0
        if n <= 0:
            out[(filt, night, '')] = [r for _, r in items]
            continue
        visits, cur = [], []
        for t, r in items:
            if cur and t != float('inf') and cur[-1][0] != float('inf') and (t - cur[-1][0]) * 1440 > gap_min:
                visits.append(cur)
                cur = []
            cur.append((t, r))
        if cur:
            visits.append(cur)
        for v in visits:
            runs = [v[i:i + n] for i in range(0, len(v), n)]
            if len(runs) > 1 and len(runs[-1]) < n:
                runs[-2].extend(runs.pop())
            for run in runs:
                t0 = run[0][0]
                tag = ''
                if t0 != float('inf'):
                    from astropy.time import Time
                    tag = Time(t0, format='mjd').isot[11:19].replace(':', '')
                out[(filt, night, tag)] = [r for _, r in run]
    return out


def frame_bands(fits_dir):
    """The SDSS-like bands of the frames in a workspace, from their Lulin file names (…_gp_…, …_up_…)."""
    import re
    try:
        names = os.listdir(fits_dir) if fits_dir and os.path.isdir(fits_dir) else []
    except OSError:
        return []
    return sorted({m.group(1) for n in names for m in [re.search(r'_([ugriz])p?_', n)] if m})


def missing_bands(main, fits_dir):
    """A workspace set up by hand (no catalog_bands): {band: 'gaia'} for the bands its frames are in that the main
    catalogue has no column for (SkyMapper and Pan-STARRS have no SDSS u: AT2026alof u, 2026-12-02, stopped with
    "Missing columns: ['u', 'u_err']"). Gaia XP gives synthetic SDSS magnitudes all over the sky."""
    import re
    import yaml
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'app', 'vendor', 'autophot',
                               'databases', 'catalog.yml')) as f:
            have = set((yaml.safe_load(f) or {}).get(main) or {})
        names = os.listdir(fits_dir) if fits_dir and os.path.isdir(fits_dir) else []
    except (OSError, yaml.YAMLError):
        return {}
    bands = {m.group(1) for n in names for m in [re.search(r'_([ugriz])p?_', n)] if m}
    out = {b: 'gaia' for b in sorted(bands) if b not in have}
    if out:
        print(f'[web] {main} has no {" ".join(out)}: calibrated with Gaia XP', flush=True)
    return out


def make_stacks(cfg_in, tdir):
    """疊圖打勾時，執行前先疊：同一濾鏡、同一晚（UT 往前推 12 小時的日期）、至少兩張的組各疊成 stack_<濾鏡>_<日期>.fits。
    設了 stack_size（{波段: 張數, '*': 張數}）時改成按時間分組（group_frames）：每個 visit 內每 N 張疊一張
    stack_<濾鏡>_<日期>_<第一張的 UT 時分秒>.fits，一張的組直接量單張，這樣一晚可以量出好幾個時間點。
    組成、設定、檔案修改時間都沒變的組直接沿用上次的疊圖；組不存在了的疊圖移到 .removed/stacks/。回傳新的 stacks 記錄。"""
    import shutil
    from astropy.io import fits
    from astropy.time import Time
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from autophot_stack import StackError, stack

    top = cfg_in['fits_dir']
    old = cfg_in.get('stacks') or {}
    opts = {'align': cfg_in.get('stack_align') or 'auto', 'combine': cfg_in.get('stack_combine') or 'mean',
            'sigma': float(cfg_in.get('stack_sigma') or 3.0)}
    entries = []
    for root_dir, dirs, names in os.walk(top):
        rel_root = os.path.relpath(root_dir, top)
        if rel_root != '.' and (cfg_in.get('top_only', True) or rel_root.split(os.sep)[0] == 'templates'):
            dirs[:] = []
            continue
        dirs[:] = [d for d in dirs if d != 'templates' and not d.startswith('.')]
        for n in sorted(names):
            rel = os.path.normpath(os.path.join(rel_root, n))
            if not n.lower().endswith(FITS_EXT) or rel in old:
                continue
            try:
                h = fits.getheader(os.path.join(top, rel))
            except Exception:
                continue
            if h.get('STACKREF'):                       # 別的方式留下的疊圖，不要再疊
                continue
            filt = str(h.get('FILTER') or h.get('FILTER1') or '').strip()
            try:
                t_obs = Time(str(h.get('DATE-OBS', '')).replace(' ', 'T'), format='isot')
                night, mjd = (t_obs - 0.5).isot[:10], float(t_obs.mjd)
            except ValueError:
                night, mjd = str(h.get('DATE-OBS', ''))[:10] or 'unknown', None
            entries.append((rel, filt, night, mjd))
    sizes = cfg_in.get('stack_size') or None
    groups = group_frames(entries, sizes, float(cfg_in.get('stack_visit_gap_min') or 30))
    # 指定的組（auto photometry 的 _rescueTS：TS 失敗的影像連同前後各一張）：{tag: [檔名…]}，只疊這些
    explicit = cfg_in.get('stack_groups') or None
    if explicit:
        by_base = {os.path.basename(e[0]): e for e in entries}
        groups = {}
        for tag, names in sorted(explicit.items()):
            ms = sorted((by_base[n] for n in names if n in by_base), key=lambda e: e[3] if e[3] is not None else 0)
            if len(ms) >= 2:
                groups[(ms[0][1], ms[0][2], str(tag))] = [m[0] for m in ms]
        print(f'[web] stacking the given groups: {len(groups)}', flush=True)
    if sizes:
        print('[web] stacking in time order: ' + ', '.join(f'{k} {v} per stack' for k, v in sorted(sizes.items())), flush=True)

    new = {}
    for (filt, night, tag), members in sorted(groups.items()):
        if len(members) < 2:
            print(f'[web] stacking: {filt} {night}{" " + tag if tag else ""} has a single frame; measured as it is', flush=True)
            continue
        safe = ''.join(c for c in filt if c.isalnum())[:16] or 'filter'
        name = f'stack_{safe}_{night.replace("-", "")}{"_" + tag if tag else ""}.fits'
        mtime = max(os.path.getmtime(os.path.join(top, m)) for m in members)
        prev = old.get(name) or {}
        if (os.path.isfile(os.path.join(top, name)) and sorted(prev.get('members', [])) == sorted(members)
                and all(prev.get(k) == v for k, v in opts.items()) and prev.get('mtime') == mtime
                and stack_is_current(os.path.join(top, name))):
            print(f'[web] stacking: {name} is up to date ({len(members)} frames)', flush=True)
            new[name] = prev
            continue
        print(f'[web] stacking {filt} {night}{" " + tag if tag else ""}: {len(members)} frames → {name}', flush=True)
        try:
            r = stack({'files': [os.path.join(top, m) for m in members], 'out': os.path.join(top, name),
                       'telescope_yml': os.path.join(cfg_in['wdir'], 'telescope.yml'), **opts})
        except StackError as e:
            sys.exit(f'Stacking {filt} {night} failed: {e}')
        new[name] = {'members': members, **opts, 'mtime': mtime, 'time': time.time(), 'filter': filt, 'night': night,
                     'align_used': r['align'], 'rms': r['rms'], 'rms_single': r['rms_single']}
    # 組沒了（影像被移除）或沒記在 target.json 的舊疊圖（例如上一輪中途被停掉）：都移走，免得被當成影像量
    on_disk = {n for n in os.listdir(top) if n.startswith('stack_') and n.lower().endswith(('.fits', '.fit'))}
    for name in (set(old) | on_disk) - set(new):
        p = os.path.join(top, name)
        if os.path.isfile(p):
            dest = os.path.join(tdir, '.removed', 'stacks', time.strftime('%Y%m%d-%H%M%S_') + name)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.move(p, dest)
        print(f'[web] stacking: {name} no longer has a group; moved to .removed/stacks/', flush=True)
    # 記回 target.json（只動 stacks，其他設定保持網頁存的）
    cfg_now = json.loads(open(os.path.join(tdir, 'target.json')).read())
    cfg_now['stacks'] = new
    with open(os.path.join(tdir, 'target.json'), 'w') as f:
        f.write(json.dumps(cfg_now, ensure_ascii=False, indent=1))
    return new


VIZIER_SERVERS = ('vizier.cds.unistra.fr', 'vizier.cfa.harvard.edu')   # ones astroquery's conf accepts


def vizier_ok(host, timeout=20):
    import requests
    try:
        r = requests.get(f'https://{host}/viz-bin/votable', timeout=timeout,
                         params={'-source': 'I/239/hip_main', '-c': '0 +0', '-c.rd': '1', '-out.max': '1'})
        return r.status_code == 200
    except Exception:
        return False


def vizier_mirror(wdir, ok=vizier_ok):
    """The first VizieR server that answers. CDS answered every query with 404 on 2026-11-18 (AT 2026ajby's u
    catalogue, SDSS from VizieR: the image was aborted). AutoPhOT measures each image in a subprocess, so the choice
    goes into an astroquery.cfg that ASTROPY_CONFIG_DIR points the subprocesses at; None when CDS works."""
    if ok(VIZIER_SERVERS[0]):
        return None
    for host in VIZIER_SERVERS[1:]:
        if ok(host):
            d = os.path.join(wdir, '.astropy_config')
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, 'astroquery.cfg'), 'w') as fh:
                fh.write(f'[vizier]\nserver = {host}\n')
            os.environ['ASTROPY_CONFIG_DIR'] = d
            try:
                from astroquery.vizier import conf
                conf.server = host
            except Exception:
                pass
            print(f'[web] VizieR: {VIZIER_SERVERS[0]} does not answer; using {host}', flush=True)
            return host
    print('[web] VizieR: no server answers; catalogues from VizieR will fail', flush=True)
    return None


def purge_vizier_errors(cache_dir=None):
    """Delete VizieR error pages from astroquery's cache. Vizier asks with cache=True, so an error answer is replayed
    for a week: CDS's 404 page, and CfA's 'The database is not currently reachable' VOTable (2026-11-18 16:51) that
    AutoPhOT read as an empty SDSS catalogue for AT 2026ajby's u image. Answers that hold a table, or say there is
    nothing there, stay. Returns the names removed."""
    import pickle
    if cache_dir is None:
        from astroquery.vizier import Vizier
        cache_dir = Vizier.cache_location
    if not cache_dir or not os.path.isdir(cache_dir):
        return []
    gone = []
    for name in os.listdir(cache_dir):
        path = os.path.join(cache_dir, name)
        try:
            with open(path, 'rb') as fh:
                body = getattr(pickle.load(fh), 'content', b'') or b''
        except Exception:
            continue
        head = body[:4000].lstrip().lower()
        if b'<table' in body.lower():
            continue
        if head.startswith(b'<!doctype html') or head.startswith(b'<html') or b'value="error"' in body.lower():
            try:
                os.remove(path)
                gone.append(name)
            except OSError:
                pass
    if gone:
        print(f'[web] VizieR: removed {len(gone)} cached error answer(s)', flush=True)
    return gone


def quiet_gaiaxpy():
    """GaiaXPy writes ./output_synthetic_photometry.csv after every XP batch and says so on a line ending in '\\r';
    AutoPhOT uses the returned table only, so keep the file (and the line) out of the workspace."""
    try:
        import gaiaxpy
    except Exception:
        return
    gen = gaiaxpy.generate
    if getattr(gen, 'kinder_quiet', False):
        return

    def generate(*a, **kw):
        kw.setdefault('save_file', False)
        return gen(*a, **kw)
    generate.kinder_quiet = True
    gaiaxpy.generate = generate


def stack_is_current(path):
    """疊圖的 gain 是現在的寫法（STACKGV，見 autophot_stack.STACK_GAIN_VERSION）才沿用。舊的疊圖：2026-11-17 以前
    留下參考影像的 GAIN（SLT 是 '0.95 [electrons/ADU]'，AutoPhOT 讀不到就當 1；LOT 是單張的 0.92），#113 的寫成
    N × 1，S/N 都低估 √N 倍上下，要重疊。"""
    from astropy.io import fits
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from autophot_stack import STACK_GAIN_VERSION
    try:
        v = fits.getheader(path).get('STACKGV')
    except Exception:
        return False
    return isinstance(v, int) and not isinstance(v, bool) and v >= STACK_GAIN_VERSION


def normalize_gain(cfg_in):
    """把每張單張影像的 gain 寫成 AutoPhOT 讀得懂、而且對的數字（只動工作區自己的複本，加進來的影像都是複製的）：
      - BUNIT electron（鹿林舊版 pipeline 的輸出）卻還寫著相機的 GAIN：改成 1，不然 AutoPhOT 會再乘一次；
      - GAIN 是 '0.95 [electrons/ADU]' 這種帶單位的字串（SLT）：AutoPhOT 讀不到就退回 1，改成數字 0.95。
    原值留在 GAINORIG。疊好的圖（STACKCMB）不動，它的 GAIN 是 N × 單張 gain。"""
    from astropy.io import fits
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from autophot_stack import frame_gain, telescope_keys

    top = cfg_in['fits_dir']
    yml = os.path.join(cfg_in.get('wdir') or '', 'telescope.yml')
    changed = []
    for name in sorted(os.listdir(top)):
        path = os.path.join(top, name)
        if not (os.path.isfile(path) and name.lower().endswith(('.fits', '.fit', '.fts'))):
            continue
        try:
            with fits.open(path, mode='update', memmap=False) as hdul:
                # 看 header 找影像那一層，不讀資料：update 模式下讀過資料（例如有 BZERO）關檔時可能整個重寫
                hdu = next((x for x in hdul if x.header.get('NAXIS') == 2), None)
                if hdu is None:
                    continue
                h = hdu.header
                if 'STACKCMB' in h:
                    continue
                key = telescope_keys(yml, h)['gain']
                if not isinstance(key, str):
                    continue
                g, why = frame_gain(h, key)
                now = h.get(key)
                if g is None or (isinstance(now, (int, float)) and not isinstance(now, bool) and float(now) == g):
                    continue
                h['GAINORIG'] = (str(now), f'{key} before Kinder rewrote it')
                h[key] = (g, f'e-/unit ({why})')
                changed.append(name)
        except Exception as e:                      # 一張壞掉的影像不擋整個執行；AutoPhOT 自己會再報
            print(f'[web] gain: could not check {name}: {e}', flush=True)
    if changed:
        print(f'[web] gain: {len(changed)} frame(s) given a numeric gain AutoPhOT can read', flush=True)
    return changed


def ensure_astrometry(cfg_in, tdir):
    """執行前每張要量的影像都先做一次 astrometry（astrometry_solve.py，跟 Reduction 同一套 solve-field 做法），WCS 寫回影像本身。
    做過的影像 header 有 KWASTROM（solved / failed），已經是 Astrometry.net 解過的（例如 Reduction、伺服器上校正好的）也跳過，
    所以每張只會做一次。解不出來的照樣交給 AutoPhOT（它自己還會再試）。"""
    from concurrent.futures import ThreadPoolExecutor

    from astropy.io import fits
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import astrometry_solve as asv

    solver = asv.find_solve_field()
    if not solver:
        print('[web] astrometry: solve-field not found on this server; AutoPhOT does its own WCS', flush=True)
        return
    top = cfg_in['fits_dir']
    stacks = set(cfg_in.get('stacks') or {})
    todo = []
    for root_dir, dirs, names in os.walk(top):
        rel_root = os.path.relpath(root_dir, top)
        if rel_root != '.' and (cfg_in.get('top_only', True) or rel_root.split(os.sep)[0] == 'templates'):
            dirs[:] = []
            continue
        dirs[:] = [d for d in dirs if d != 'templates' and not d.startswith('.') and not d.endswith('_REDUCED')]
        for n in sorted(names):
            rel = os.path.normpath(os.path.join(rel_root, n))
            if not n.lower().endswith(('.fits', '.fit', '.fts')) or rel in stacks:
                continue
            path = os.path.join(top, rel)
            try:
                h = fits.getheader(path)
            except Exception:
                continue
            if h.get(asv.MARK) or any('Astrometry.net' in str(c[1]) for c in h.cards if c[0] in ('HISTORY', 'COMMENT')):
                continue
            todo.append(path)
    if not todo:
        print('[web] astrometry: every frame already has its WCS', flush=True)
        return
    print(f'[web] astrometry: solving {len(todo)} frame(s) with solve-field before AutoPhOT', flush=True)
    work = os.path.join(tdir, '.astrometry')
    os.makedirs(work, exist_ok=True)

    def one(path):
        rec = asv.solve(path, path, solver, log=lambda t: print(f'[web] astrometry: {t}', flush=True), workdir=work)
        if rec['status'] != 'solved':
            try:
                with fits.open(path, mode='update') as hdul:
                    hdul[0].header[asv.MARK] = ('failed', f"Kinder solve-field: {rec.get('reason', '')}"[:68])
            except Exception:
                pass
        return rec['status'] == 'solved'

    with ThreadPoolExecutor(max_workers=max(1, min(4, (os.cpu_count() or 2) // 2))) as ex:
        ok = sum(ex.map(one, todo))
    print(f'[web] astrometry: {ok} of {len(todo)} solved', flush=True)


MIN_TS_BOX = 3.0      # arcmin：比這小的方框星太少，對齊必定失敗（AT 2026ajby 2026-11-17：1.16′ = 88 px，g/r/i/z 全沒減）


def template_box(files, ra, dec):
    """模板在目標周圍真正有資料的方框邊長（arcmin），所有模板取最小；量不到回 None。
    只有一小塊資料的模板（< MIN_TS_BOX，例如目標落在 SkyMapper 每張 CCD 邊上的 u）不拿來縮框：那個波段反正對不齊、
    退回 w/o TS，其他波段照它們自己的模板裁。所有模板都這麼小時才用最小的。

    Pan-STARRS 的模板是從單一 skycell 切出來的：目標靠近 skycell 邊緣時，超出的部分是空白，
    AutoPhOT 會把空白邊裁掉，結果模板只蓋到科學影像的一小塊（例如 6′×5′ 對 13′×13′），
    低於 AutoPhOT 要求的 25% 覆蓋率，所有對齊方法都被拒絕、整張不做 TS。"""
    import numpy as np
    from astropy.io import fits
    from astropy.wcs import WCS
    from astropy.wcs.utils import proj_plane_pixel_scales
    sides = []
    for f in files:
        try:
            with fits.open(f) as hdul:
                hdu = next(h for h in hdul if h.data is not None and getattr(h.data, 'ndim', 0) == 2)
                data = np.asarray(hdu.data, dtype=float)
                wcs = WCS(hdu.header).celestial
            x, y = (float(v) for v in wcs.all_world2pix(ra, dec, 0))
            ok = np.isfinite(data) & (data != 0)          # 空白的地方是 NaN 或 0
            rows, cols = np.flatnonzero(ok.mean(axis=1) > 0.5), np.flatnonzero(ok.mean(axis=0) > 0.5)
            if not len(rows) or not len(cols):
                continue
            half = min(x - cols[0], cols[-1] - x, y - rows[0], rows[-1] - y)   # 目標到最近一邊（像素）
            scale = float(np.mean(proj_plane_pixel_scales(wcs))) * 3600          # arcsec/px
            side = max(0.0, float(2 * half * scale / 60))     # plain float: numpy scalars break AutoPhOT's input.yaml
            print(f'[web] template {os.path.basename(f)}: {side:.1f}′ of data around the target', flush=True)
            sides.append((side, os.path.basename(f)))
        except Exception as e:                            # 量不到就不裁，照 AutoPhOT 原本的做法
            print(f'[web] could not measure template {os.path.basename(f)}: {e}', flush=True)
    if not sides:
        return None
    big = [x for x in sides if x[0] >= MIN_TS_BOX]
    for side, name in sides:
        if big and side < MIN_TS_BOX:
            print(f'[web] template {name}: only {side:.1f}′ around the target, too small to align; that band is '
                  f'measured without template subtraction and does not shrink the box of the others', flush=True)
    return min(x[0] for x in (big or sides))


def ca_bundle():
    """urllib（astroquery、AutoPhOT 的部分查詢）要用的 CA 憑證：python.org 的 macOS Python 沒跑過 Install Certificates 時
    找不到系統憑證，Gaia、VizieR、MAST 全部 CERTIFICATE_VERIFY_FAILED（正式機 2026-11-16 AT2026afqt 就這樣失敗）。
    requests 用自己的 certifi 所以沒事；這裡讓 urllib 也用 certifi。已經設了 SSL_CERT_FILE 就不動。"""
    if os.environ.get('SSL_CERT_FILE'):
        return os.environ['SSL_CERT_FILE']
    try:
        import certifi
    except ImportError:
        return None
    os.environ['SSL_CERT_FILE'] = certifi.where()          # 子行程（AutoPhOT 每張影像一個）也繼承
    return os.environ['SSL_CERT_FILE']


def main():
    tdir = Path(sys.argv[1]).resolve()
    ca_bundle()
    ap_dir = os.environ.get('AUTOPHOT_DIR') or os.getcwd()     # AutoPhOT 的模組（autophot、prepare、lightcurve）在這裡
    if ap_dir not in sys.path:
        sys.path.insert(1, ap_dir)
    cfg_in = json.loads((tdir / 'target.json').read_text())

    from autophot import AutomatedPhotometry
    import yaml

    config = AutomatedPhotometry.load()
    config['fits_dir'] = cfg_in['fits_dir']
    config['wdir'] = cfg_in['wdir']
    ra, dec = parse_coord(cfg_in.get('ra'), cfg_in.get('dec'))
    if ra is not None:
        # 給了座標就不能再給真實名稱（AutoPhOT 會當成設定衝突），名稱只留在網頁顯示；網頁一定會給座標
        config['target_name'], config['target_ra'], config['target_dec'] = 'Transient', ra, dec
    else:
        config['target_name'] = cfg_in.get('target') or cfg_in['name']
    config['nCPU'] = int(cfg_in.get('ncpu') or 1)
    config['catalog']['use_catalog'] = cfg_in.get('catalog') or 'sdss'     # AutoPhOT 沒有預設星表，null 會直接報錯；網頁預設 SDSS
    if config['catalog']['use_catalog'] == 'pan_starrs':
        config['catalog']['use_catalog'] = 'panstarrs'    # catalog.yml 的鍵是 panstarrs（查詢時 AutoPhOT 自己再轉成 pan_starrs）
    # Gaia archive：匿名下載 XP 光譜一次最多 50 顆星，AutoPhOT 預設一批 200，多於 50 顆就 HTTP 500、退回沒有 u 的星表
    cat_cfg = config.setdefault('catalog', {})
    if int(cat_cfg.get('gaia_xp_batch_size') or 0) <= 0 or int(cat_cfg.get('gaia_xp_batch_size')) > 45:
        cat_cfg['gaia_xp_batch_size'] = 45
    quiet_gaiaxpy()
    try:
        vizier_mirror(cfg_in['wdir'])
        purge_vizier_errors()
    except Exception as e:
        print(f'[web] VizieR check skipped: {e}', flush=True)
    per_band = {str(b): str(c) for b, c in (cfg_in.get('catalog_bands') or {}).items() if b and c}
    if not cfg_in.get('catalog_bands'):
        per_band.update(missing_bands(config['catalog']['use_catalog'], config.get('fits_dir') or cfg_in.get('fits_dir')))
    gaia_bands = sorted(b for b, c in per_band.items() if c == 'gaia')
    if gaia_bands:
        # AutoPhOT stops the whole run when a catalogue query returns nothing: a Gaia archive that is down (DR4
        # maintenance, 2026-11-25) must cost only the bands calibrated against Gaia XP, not every band
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import autophot_templates as _kt
        if not _kt.gaia_cached(cfg_in['wdir'], cfg_in.get('target') or cfg_in.get('name')):
            ok, why = _kt.gaia_reachable()
            if not ok:
                # the same Gaia XP synthetic SDSS magnitudes, precomputed (Gaia DR3 GSPC on VizieR, G < 17.65)
                csv = os.path.join(cfg_in['wdir'], 'gaia_synth_catalog.csv')
                got = _kt.gaia_synth_csv(float(cfg_in['ra']), float(cfg_in['dec']), 0.35, gaia_bands, csv)
                if got:
                    for b in gaia_bands:
                        per_band[b] = 'custom'
                    config['catalog']['catalog_custom_fpath'] = csv
                    print(f'[web] Gaia archive not answering ({why}): {" ".join(gaia_bands)} calibrated with Gaia DR3 '
                          f'synthetic photometry from VizieR ({got} stars)', flush=True)
                else:
                    for b in gaia_bands:
                        per_band.pop(b)
                    print(f'[web] Gaia archive not answering ({why}): {" ".join(gaia_bands)} not calibrated in this run '
                          '(measured, no zero point)', flush=True)
    # Last resort for AutoPhOT's per-image catalogue fallback (vendored main.py, _kinder_fallback_catalogs): when every
    # other catalogue gives a band no reference stars, it tries 'custom' = Gaia DR3 synthetic SDSS photometry.
    if not config['catalog'].get('catalog_custom_fpath') and ra is not None:
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import autophot_templates as _ktf
            fb = frame_bands(config.get('fits_dir') or cfg_in.get('fits_dir'))
            if fb:
                csv = os.path.join(cfg_in['wdir'], 'gaia_synth_fallback.csv')
                got = _ktf.gaia_synth_csv(float(ra), float(dec), 0.35, fb, csv, rounds=1)
                if got:
                    config['catalog']['catalog_custom_fpath'] = csv
                    print(f'[web] fallback catalogue ready: Gaia DR3 synthetic photometry, {got} stars '
                          f'({" ".join(fb)}), used only where the other catalogues have no reference stars', flush=True)
        except Exception as e:
            print(f'[web] fallback catalogue skipped: {e}', flush=True)
    try:                                              # which catalogue calibrated each band (the Results table shows it)
        with open(tdir / 'kinder_catalogs.json', 'w') as f:
            json.dump({'default': str(config['catalog']['use_catalog']),
                       'bands': {b: ('gaia_synth' if c == 'custom' else c) for b, c in per_band.items()}}, f)
    except OSError:
        pass
    if per_band:                                      # 主星表沒有的波段（Pan-STARRS 沒有 u）→ AutoPhOT 的逐波段對照
        config['catalog']['use_catalog'] = {'default': config['catalog']['use_catalog'],
                                            **{b: 'panstarrs' if c == 'pan_starrs' else c for b, c in per_band.items()}}
    ts = config['template_subtraction']
    ts['do_subtraction'] = bool(cfg_in.get('subtraction'))
    if cfg_in.get('sub_method'):
        ts['method'] = cfg_in['sub_method']
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import autophot_templates as kt
    for step in (lambda: kt.ensure_telescope_bands(os.path.join(cfg_in['wdir'], 'telescope.yml')),  # LEGACY 沒有 z…
                 lambda: kt.purge_stale_gaia(cfg_in['wdir']),
                 lambda: kt.purge_stale_sdss(cfg_in['wdir'])):          # Gaia XP 失敗時存下的、沒有 u 的星表快取
        try:
            step()
        except Exception as e:                    # 準備工作失敗不擋執行，AutoPhOT 照原本的做
            print(f'[web] template/catalogue preparation skipped: {e}', flush=True)
    if ts['do_subtraction']:                         # 網頁 TS 區的設定
        dl = cfg_in.get('ts_download') or False
        if dl and cfg_in.get('ts_fresh', True) and not os.environ.get('KINDER_ONLY'):
            # "Delete the old templates before downloading": every <band>_template/ goes (cutout, AutoPhOT's
            # resampled copies, Kinder's survey marker), so this run downloads afresh. A one-image rerun keeps them.
            _tpl = os.path.join(config.get('fits_dir') or cfg_in.get('fits_dir') or '', 'templates')
            if os.path.isdir(_tpl):
                import shutil as _sh
                _gone = sorted(n for n in os.listdir(_tpl) if n.endswith('_template') and os.path.isdir(os.path.join(_tpl, n)))
                for n in _gone:
                    _sh.rmtree(os.path.join(_tpl, n), ignore_errors=True)
                if _gone:
                    print('[web] templates: deleted the old ' + ', '.join(_gone) + ' before downloading', flush=True)
        if dl == 'legacy_dr11':
            # Kinder's own Legacy cutout, DR11 first: AutoPhOT's downloader stops at 3000 px × 0.262″ = 13.1′
            # (AT2026alhu asked for 15′); autophot_templates switches to coarser pixels past that.
            kt.LEGACY_LAYERS = ('ls-dr11', 'ls-dr10')
            dl = 'legacy'
        if dl in ('panstarrs', 'legacy', 'sdss', 'skymapper') and not cfg_in.get('ts_force'):
            # one survey picked by hand: it for the bands it has, the best other survey for the rest
            # (Pan-STARRS has no u: AT2026alof u, 2026-12-02, had no template)
            cfg_in['ts_force'] = {b: dl for b, order in kt.SURVEYS.items() if dl in order}
            dl = 'auto'
        if dl == 'auto':                                   # 每個波段挑最好的巡天（autophot_templates.pick）
            import templates as ap_templates
            kt.install(ap_templates, force=cfg_in.get('ts_force'), bands=frame_bands(config.get('fits_dir') or cfg_in.get('fits_dir')))
            if cfg_in.get('ts_force'):
                print('[web] templates tried first: ' + ', '.join(f'{b} {s}' for b, s in sorted(cfg_in['ts_force'].items())),
                      flush=True)
            print('[web] templates: best survey per band (Legacy Survey → Pan-STARRS → SDSS → SkyMapper; u: SDSS → SkyMapper)',
                  flush=True)
            dl = 'panstarrs'                               # AutoPhOT 的下載迴圈呼叫的就是換掉的那個函式
        if dl in ('legacy', 'legacy_dr11'):                # 網頁的 Legacy DR10 / DR11 → AutoPhOT 的 legacy + legacy_layer
            ts['legacy_layer'] = 'ls-dr11' if dl == 'legacy_dr11' else 'ls-dr10'
            dl = 'legacy'
        ts['download_templates'] = dl
        ts['templates_size'] = float(cfg_in.get('ts_size') or 10)
        ts['alignment_method'] = cfg_in.get('ts_align') or 'spalipy'
        ts['forceconv'] = cfg_in.get('ts_forceconv') or 'REF'
    # Re-solve the WCS (web option, off by default): every frame already got astrometry before the run
    # (ensure_astrometry); AutoPhOT solving again can over-fit SIP (AT2026alhu LOT: 132 px) and wreck alignment.
    config.setdefault('wcs', {})['redo_wcs'] = bool(cfg_in.get('resolve_wcs'))
    # Accept an alignment whose measured offsets pass but whose evidence is only "limited" (warn: noisy
    # centroid errors, clustered stars), as the daily AUTO run does. AT2026alhu LOT vs SkyMapper: SCAMP+SWarp
    # RMS 0.6 px was thrown away for wrms_norm alone, so no subtraction. Alignments over the RMS/offset gates still fail.
    _ts = config.setdefault('template_subtraction', {})
    _ts['alignment_require_verification'] = False
    _ts['alignment_fail_on_poor_coverage'] = False
    for key, value in (cfg_in.get('overrides') or {}).items():          # 網頁「全部設定」改過的值：'photometry.detection_limit' → 5.0
        *path, last = key.split('.')
        d = config
        for k in path:
            d = d.setdefault(k, {})
        d[last] = value
        print(f'[web] {key} = {value!r}', flush=True)
    extra = yaml.safe_load(cfg_in.get('extra_yaml') or '') or {}
    if not isinstance(extra, dict):
        sys.exit('Extra settings must be YAML key: value pairs')
    deep_merge(config, extra)

    # 要量哪些影像：AutoPhOT 用 os.walk 掃整個 fits_dir，這裡把 Prepare.clean() 的清單過濾
    #   不掃子資料夾 → 只留最上層；疊圖打勾 → 只量疊好的圖（stack_with_singles 時單張也量）；沒勾 → 疊好的圖不量
    # （模板由 find_templates 另外找，不受影響）
    use_stack, with_singles = bool(cfg_in.get('stack')), bool(cfg_in.get('stack_with_singles'))
    ensure_astrometry(cfg_in, str(tdir))           # 疊圖之前：對齊也用得到 WCS
    if use_stack:
        cfg_in['stacks'] = make_stacks(cfg_in, str(tdir))
    normalize_gain(cfg_in)                         # 疊圖之後：疊好的圖已經寫了自己的 GAIN
    import prepare
    try:                                  # AutoPhOT rewrites the shared telescope.yml in place; make that whole + locked
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import autophot_templates as _kt
        _kt.atomic_telescope_writes(prepare)
    except Exception as e:
        print(f'[web] telescope.yml write guard skipped: {e}', flush=True)
    _clean = prepare.Prepare.clean
    top = os.path.realpath(config['fits_dir'])
    stack_info = cfg_in.get('stacks') or {}
    stacks = {os.path.realpath(os.path.join(top, k)) for k in stack_info}
    members = {os.path.realpath(os.path.join(top, m)) for v in stack_info.values() for m in v.get('members', [])}

    only = set(json.loads(os.environ.get('KINDER_ONLY') or '[]'))

    def clean_selected(self):
        files = _clean(self)
        kept = files
        if cfg_in.get('top_only', True):
            kept = [f for f in kept if os.path.realpath(os.path.dirname(f)) == top]
            if len(kept) != len(files):
                print(f'[web] skip subfolders: {len(files) - len(kept)} FITS in subfolders not measured', flush=True)
        if only:                                  # Results › Rerun: just these images (their AutoPhOT names)
            def base(f):
                b = os.path.splitext(os.path.basename(f))[0]
                return b.replace(' ', '_').replace('.', '_').replace('_APT', '').replace('_ERROR', '')
            pick = [f for f in kept if base(f) in only]
            print(f'[web] measuring again: {", ".join(sorted(only))} ({len(pick)} file{"s" if len(pick) != 1 else ""}); '
                  'the other results are kept', flush=True)
            return pick
        is_stack = lambda f: os.path.realpath(f) in stacks
        n_stack = sum(map(is_stack, kept))
        if use_stack:
            if not with_singles:
                n_mem = sum(1 for f in kept if os.path.realpath(f) in members)
                print(f'[web] stacking: measuring {n_stack} stack(s) instead of their {n_mem} frames', flush=True)
                kept = [f for f in kept if os.path.realpath(f) not in members]
        elif n_stack:
            print(f'[web] stacking off: {n_stack} stacked image(s) not measured', flush=True)
            kept = [f for f in kept if not is_stack(f)]
        return kept
    prepare.Prepare.clean = clean_selected

    # 自動測光換巡天那一輪（ts_force）：指定的巡天在目標位置全都沒資料（CCD 間隙）時，模板會退回第一輪用過的巡天，
    # 量出來跟第一輪一樣，白跑（AT2026afqt 2026-11-30：Pan-STARRS g 在目標是間隙，317 張又跑一遍）。這時直接結束。
    if ts['do_subtraction'] and cfg_in.get('ts_force') and cfg_in.get('auto'):
        import autophot_templates as _ktg
        _find_t = prepare.Prepare.find_templates

        def find_or_stop(self, *args, **kwargs):
            files = _find_t(self, *args, **kwargs)
            tf = os.path.join(config['fits_dir'], 'templates')
            marks = [_ktg._marker(_ktg._folder(tf, b)) or {} for b in cfg_in['ts_force']]
            if marks and all(m.get('force_gap') for m in marks):
                print('[web] the other survey has no data at the target (' + ', '.join(sorted(cfg_in['ts_force'])) +
                      '): this run would repeat the first one; stopping', flush=True)
                sys.exit(4)
            return files
        prepare.Prepare.find_templates = find_or_stop

    # 做 TS 時，把科學影像（和模板）裁成以目標為中心、模板真正有資料的方框（preprocessing.trim_image，邊長 arcmin），
    # 這樣對齊時模板幾乎蓋滿整張圖。AutoPhOT 找到模板（也下載完）之後才量得到，所以接在 find_templates 後面；
    # run_photometry 之後每張影像的設定都從同一份 input_yaml 複製，這時改還來得及。
    # 網頁 TS 區可以關掉（ts_crop），「全部設定」裡自己給了 trim_image 也不動它。
    trim_set = float((config.get('preprocessing') or {}).get('trim_image') or 0) > 0
    if ts['do_subtraction'] and cfg_in.get('ts_crop', True) and not trim_set and ra is not None:
        _find_templates = prepare.Prepare.find_templates

        def find_and_crop(self, *args, **kwargs):
            files = _find_templates(self, *args, **kwargs)
            side = template_box(files, ra, dec)
            if side is None:
                return files
            if side < 0.5:
                print('[web] the target is at the edge of the template or outside it: no crop; choose another survey '
                      'or your own template', flush=True)
                return files
            # 留一點邊。一定要是 Python float：AutoPhOT 把設定寫進 images_REDUCED/input.yaml 給每張影像的子程序讀，
            # numpy 的數字會寫成 !!python/object 標籤，子程序用 safe_load 讀不回來，整次執行每張都失敗
            box = float(round(float(side) * 0.9, 2))
            self.input_yaml.setdefault('preprocessing', {})['trim_image'] = box
            print(f'[web] template subtraction: measuring a {box:g}′ box around the target, the part of each image the '
                  f'template covers' + (' (small: few calibration stars; a survey with a bigger template helps)' if box < 3 else ''),
                  flush=True)
            return files
        prepare.Prepare.find_templates = find_and_crop
    print(f"[web] fits_dir = {config['fits_dir']}", flush=True)
    print(f"[web] target   = {config['target_name']}  RA={config.get('target_ra')}  Dec={config.get('target_dec')}", flush=True)
    t0 = time.time()
    output_file = AutomatedPhotometry.run_photometry(default_input=config)
    result = {'output_file': output_file, 'time': time.time(), 'elapsed': time.time() - t0, 'plots': [], 'errors': []}

    # 光變曲線與表：存在 LightCurve_Output.csv 同一個資料夾
    if output_file and os.path.isfile(output_file):
        import matplotlib
        matplotlib.use('Agg')
        from lightcurve import generate_photometry_table, plot_lightcurve
        for method in ('PSF', 'AP'):
            for name, fn in (('plot_lightcurve', lambda: plot_lightcurve(output_file, snr_limit=3, method=method, input_yaml=config)),
                             ('generate_photometry_table', lambda: generate_photometry_table(output_file, snr_limit=3, method=method, input_yaml=config))):
                try:
                    fn()
                    print(f'[web] {name} ({method}) done', flush=True)
                except Exception as e:                      # 一種方法沒有結果時不要整個失敗
                    result['errors'].append(f'{name} ({method}): {type(e).__name__}: {e}')
                    print(f'[web] {name} ({method}) failed: {e}', flush=True)
    (tdir / 'result.json').write_text(json.dumps(result, indent=1))
    print(f'[web] finished in {result["elapsed"]:.0f} s → {output_file}', flush=True)


def _record_exit(code):
    try:
        (Path(sys.argv[1]).resolve() / 'exit.json').write_text(json.dumps({'code': code, 'time': time.time()}))
    except OSError:
        pass


if __name__ == '__main__':
    try:
        main()
    except SystemExit as e:
        _record_exit(0 if e.code in (None, 0) else 1)
        raise
    except BaseException:
        _record_exit(1)
        raise
    _record_exit(0)
