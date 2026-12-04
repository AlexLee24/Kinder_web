"""每個波段挑最好的模板（ts_download = 'auto'），給 autophot_web_run.py 用。

AutoPhOT 一次只能從一個巡天下載模板，而且只看下載成不成功，不看模板在目標周圍蓋到多少：
  - Pan-STARRS 是從單一 skycell 切的，目標靠近 skycell 邊緣時只剩幾角分有資料（AT2026afqt 2026-11-16：10′ 只剩 5.2′），
    裁小以後星太少，對齊（z）和 SFFT kernel（r，flux scale 差 39%）都失敗，只好退回不減；
  - Pan-STARRS 沒有 u，SDSS 只蓋北天和赤道帶，Legacy Survey 沒有 u，AutoPhOT 自己的 Legacy 下載只有 gri。
所以這裡把 AutoPhOT 的 download_panstarrs_template 換成 pick()：每個波段依序試 SURVEYS 裡的巡天，量目標周圍真正
有資料的方框邊長，夠大（≥ GOOD_FRACTION × 要的大小）就用，都不夠就用最大的。u 波段南天用 SkyMapper（幾張曝光疊起來）。

選好的模板寫成 <band>_template/<巡天>_<band>_band_template.fits，旁邊的 kinder_template.json 記下巡天、大小和方框；
同樣的設定下次直接沿用（AutoPhOT 處理過的衍生檔也留著），設定變了就整個資料夾清掉重下載（AutoPhOT 會優先用
*.fits.original，不清乾淨會用到舊模板）。

另外兩件跟模板／u 校正有關、在跑 AutoPhOT 之前要做的事：
  ensure_telescope_bands  wdir/telescope.yml 裡 LEGACY / SDSS / SkyMapper 缺的波段對照補上（LEGACY 沒有 z、SDSS 只有 r），
                          不然 AutoPhOT 會停下來問，自動跑時只能接受預設答案；
  purge_stale_gaia        Gaia XP 合成測光失敗時（2026-11-18 Gaia archive 回 HTTP 500）AutoPhOT 退回只有 G/BP/RP 的星表，
                          還把它存成快取，之後每次都讀這份沒有 u 的快取，u 永遠校正不了：沒有 SdssStd_mag_u 的快取刪掉重查。
"""
import io
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

SURVEYS = {
    'u': ('sdss', 'skymapper'),
    'g': ('legacy', 'panstarrs', 'sdss', 'skymapper'),
    'r': ('legacy', 'panstarrs', 'sdss', 'skymapper'),
    'i': ('legacy', 'panstarrs', 'sdss', 'skymapper'),
    'z': ('legacy', 'panstarrs', 'sdss', 'skymapper'),
}
OTHER_BANDS = ('panstarrs',)            # y, w …
GOOD_FRACTION = 0.8                     # 目標周圍有資料的方框 ≥ 要的大小 × 0.8 就算夠
MIN_FORCE_SIDE = 3.0                    # 指定的巡天（force）至少要有這麼大（arcmin）才用
MARKER = 'kinder_template.json'
MARKER_VERSION = 3                      # 2: SkyMapper on a target-centred grid (#122); 3: with a CD matrix
LEGACY_LAYERS = ('ls-dr10', 'ls-dr11')
LEGACY_PIXSCALE = 0.262
LEGACY_MAX_PIX = 3000                   # viewer 的 fits-cutout 上限
SKYMAPPER_SIAP = 'https://api.skymapper.nci.org.au/public/siap/dr4/query'
SKYMAPPER_MAX_IMAGES = 8
TIMEOUT = 120
UA = 'Kinder-pipeline-templates/1.0'
LABELS = {'panstarrs': 'Pan-STARRS', 'legacy': 'Legacy Survey', 'sdss': 'SDSS', 'skymapper': 'SkyMapper'}


import sys
import threading

_LOG_LOCK = threading.Lock()
_LEGACY_LOCK = threading.Lock()     # one Legacy cutout at a time: g, r, i together get HTTP 429 (2026-12-04)
LEGACY_429_WAITS = (15, 45, 90)     # s to wait after a 429 before asking again (Retry-After wins when given)


def log(msg):
    # one write per line: bands downloading at the same time otherwise run their lines together
    with _LOG_LOCK:
        sys.stdout.write(f'[web] {msg}\n')
        sys.stdout.flush()


def _get(url, params=None, timeout=TIMEOUT):
    import requests
    r = requests.get(url, params=params, headers={'User-Agent': UA}, timeout=timeout)
    r.raise_for_status()
    return r


LEGACY_DEADLINE = 240        # s for one Legacy cutout in all (a slow server trickles a 20 MB cutout for minutes)
LEGACY_COOLDOWN = 3600       # s: after Legacy timed out or failed, later bands / runs go straight to the next survey
LEGACY_HEALTH = Path(tempfile.gettempdir()) / 'kinder_legacy_health.json'


def _legacy_bad_since():
    """Seconds since Legacy last timed out / failed, if within LEGACY_COOLDOWN (shared by every run on this machine)."""
    import time
    try:
        h = json.loads(LEGACY_HEALTH.read_text())
        age = time.time() - float(h.get('at', 0))
        return (age, h.get('why', '')) if age < LEGACY_COOLDOWN else None
    except (OSError, ValueError):
        return None


def _legacy_mark(bad, why=''):
    import time
    try:
        if bad:
            LEGACY_HEALTH.write_text(json.dumps({'at': time.time(), 'why': str(why)[:200]}))
        else:
            LEGACY_HEALTH.unlink(missing_ok=True)
    except OSError:
        pass


def _get_within(url, params, deadline, label=''):
    """The body of a GET that must finish within `deadline` seconds in all (requests' timeout is per read only)."""
    import time

    import requests
    end = time.monotonic() + deadline
    with requests.get(url, params=params, headers={'User-Agent': UA}, timeout=TIMEOUT, stream=True) as r:
        r.raise_for_status()
        buf = bytearray()
        start = last = time.monotonic()
        total = int(r.headers.get('Content-Length') or 0)
        for chunk in r.iter_content(1 << 16):
            buf += chunk
            now = time.monotonic()
            if label and now - last >= 30:            # a slow server: say it is still coming, not stuck
                last = now
                log(f'{label}: still downloading, {len(buf) / 1e6:.1f}' + (f' of {total / 1e6:.0f}' if total else '')
                    + f' MB after {now - start:.0f} s (gives up at {deadline} s)')
            if time.monotonic() > end:
                raise TimeoutError(f'not done after {deadline} s')
        return bytes(buf)


# ── how much of a template has data around the target ─────────────────────────

def usable_side(path, ra, dec):
    """模板在目標周圍真正有資料的方框邊長（arcmin）：目標到資料最近一邊的距離 × 2；目標不在資料裡是 0。"""
    import numpy as np
    from astropy.io import fits
    from astropy.wcs import WCS
    from astropy.wcs.utils import proj_plane_pixel_scales
    with fits.open(path) as hdul:
        hdu = next(h for h in hdul if h.data is not None and getattr(h.data, 'ndim', 0) == 2)
        data = np.asarray(hdu.data, dtype=float)
        wcs = WCS(hdu.header).celestial
    x, y = (float(v) for v in wcs.all_world2pix(ra, dec, 0))
    ok = np.isfinite(data) & (data != 0)
    rows, cols = np.flatnonzero(ok.mean(axis=1) > 0.5), np.flatnonzero(ok.mean(axis=0) > 0.5)
    if not len(rows) or not len(cols):
        return 0.0
    xi, yi = int(round(x)), int(round(y))
    near = ok[max(0, yi - 2):yi + 3, max(0, xi - 2):xi + 3]
    if not near.size or near.mean() < 0.5:            # the target in a chip gap / masked hole (Pan-STARRS AT2026afqt g)
        return 0.0
    half = min(x - cols[0], cols[-1] - x, y - rows[0], rows[-1] - y)
    scale = float(np.mean(proj_plane_pixel_scales(wcs))) * 3600
    return max(0.0, float(2 * half * scale / 60))


# ── downloaders: each writes one 2-D FITS into `dest` and returns its path, or None ────────────────

def fetch_panstarrs(ra, dec, size, dest, band, autophot_fn=None):
    if band not in 'grizy':
        return None
    if dec < -30.5:
        return None
    if autophot_fn is None:
        from templates import download_panstarrs_template as autophot_fn
    p = autophot_fn(ra=ra, dec=dec, size=size, template_folder=str(dest), band=band)
    return Path(p) if p else None


def _legacy_cutout(params, band):
    """One Legacy fits-cutout, one band at a time; HTTP 429 (too many requests) waits and asks again."""
    import requests
    with _LEGACY_LOCK:
        for i, wait in enumerate((0,) + LEGACY_429_WAITS):
            if wait:
                time.sleep(wait)
            try:
                return _get_within('https://www.legacysurvey.org/viewer/fits-cutout', params, LEGACY_DEADLINE,
                                   label=f'template {band}: Legacy {params.get("layer")}')
            except requests.HTTPError as e:
                r = e.response
                if r is None or r.status_code != 429 or i == len(LEGACY_429_WAITS):
                    raise
                try:
                    nxt = max(LEGACY_429_WAITS[i], min(300, int(r.headers.get('Retry-After', 0))))
                except ValueError:
                    nxt = LEGACY_429_WAITS[i]
                log(f'template {band}: Legacy says too many requests (429); asking again in {nxt} s')
                if nxt != LEGACY_429_WAITS[i]:
                    time.sleep(nxt - LEGACY_429_WAITS[i])


def fetch_legacy(ra, dec, size, dest, band):
    """Legacy Survey DR10（不行再 DR11）viewer 的單波段 fits-cutout；AutoPhOT 自己的只有 gri。"""
    import io

    import numpy as np
    from astropy.io import fits
    if band not in 'griz':
        return None
    bad = _legacy_bad_since()
    if bad:
        log(f'template {band}: Legacy was slow or failing {bad[0] / 60:.0f} min ago ({bad[1]}); '
            'skipping it, going straight to Pan-STARRS')
        return None
    # The viewer cuts at most LEGACY_MAX_PIX px: past 13.1′ at the native 0.262″ use coarser pixels so the whole
    # size asked for comes back (a LOT frame is 13′; a 9′ box left AT2026alhu with 6 stars for SFFT).
    pixscale = max(LEGACY_PIXSCALE, round(size * 60 / LEGACY_MAX_PIX + 0.0005, 3))
    npix = min(LEGACY_MAX_PIX, int(round(size * 60 / pixscale)))
    errors = 0
    for layer in LEGACY_LAYERS:
        try:
            log(f'template {band}: downloading Legacy {layer} ({npix}×{npix} px at {pixscale:g}″; the server can take a few minutes)')
            content = _legacy_cutout({'ra': f'{ra:.6f}', 'dec': f'{dec:.6f}', 'layer': layer,
                                      'pixscale': pixscale, 'bands': band, 'size': npix}, band)
            with fits.open(io.BytesIO(content)) as hdul:
                hdu = next(h for h in hdul if h.data is not None)
                data = np.asarray(hdu.data, dtype='float32')
                head = hdu.header.copy()
        except TimeoutError as e:
            log(f'template {band}: Legacy {layer} too slow ({e}); trying the next survey')
            _legacy_mark(True, f'{layer} too slow')
            return None
        except Exception as e:
            log(f'template {band}: Legacy {layer} cutout failed ({e})')
            errors += 1
            continue
        if data.ndim == 3:
            data = data[0]
        if not np.isfinite(data).any() or not np.any(data[np.isfinite(data)] != 0):
            continue                                   # 沒蓋到：全是 0
        for k in ('NAXIS3', 'CTYPE3', 'CRPIX3', 'CRVAL3', 'CDELT3', 'CUNIT3', 'BANDS', 'BAND0', 'BAND1', 'BAND2'):
            head.remove(k, ignore_missing=True)
        head['NAXIS'] = 2
        head.update({'TELESCOP': 'LEGACY', 'INSTRUME': 'SURVEY', 'FILTER': band, 'LSLAYER': layer})
        out = Path(dest) / f'legacy_{band}_band_template.fits'
        fits.PrimaryHDU(data, head).writeto(out, overwrite=True)
        _legacy_mark(False)
        return out
    if errors == len(LEGACY_LAYERS):                  # server errors on every layer (not just no coverage here)
        _legacy_mark(True, 'cutout failed')
    return None


def sdss_covers(ra, dec):
    import json as _json
    r = _get('https://skyserver.sdss.org/dr18/SkyServerWS/SearchTools/SqlSearch',
             {'cmd': f'select count(*) as n from dbo.fGetNearbyObjEq({ra:.6f},{dec:.6f},2)', 'format': 'json'}, timeout=30)
    return int(_json.loads(r.content)[0]['Rows'][0]['n']) > 0


def fetch_sdss(ra, dec, size, dest, band, autophot_fn=None):
    if band not in 'ugriz':
        return None
    try:
        if not sdss_covers(ra, dec):
            return None
    except Exception as e:
        log(f'template {band}: SDSS footprint check failed ({e})')
        return None
    if autophot_fn is None:
        from templates import download_sdss_template as autophot_fn
    p = autophot_fn(ra=ra, dec=dec, size=size, template_folder=str(dest), f=band)
    return Path(p) if p else None


def skymapper_images(ra, dec, band, size):
    """SkyMapper DR4 蓋住目標的曝光（不必蓋滿整個方框，疊起來會補齊）：長的（main survey 100 s）在前。"""
    import csv
    import io
    r = _get(SKYMAPPER_SIAP, {'POS': f'{ra:.6f},{dec:.6f}', 'SIZE': f'{size / 60:.4f}', 'BAND': band,
                              'FORMAT': 'image/fits', 'INTERSECT': 'CENTER', 'RESPONSEFORMAT': 'CSV'})
    rows = [x for x in csv.DictReader(io.StringIO(r.text)) if x.get('get_image')]
    rows.sort(key=lambda x: (-float(x.get('exptime') or 0), x.get('mjd_obs') or ''))
    return rows


SKYMAPPER_SCALE = 0.497                 # arcsec/px of SkyMapper's images


def target_grid(ra, dec, size, scale):
    """A north-up TAN grid of size arcmin, scale arcsec/px, centred on the target."""
    from astropy.wcs import WCS
    n = int(round(size * 60 / scale))
    w = WCS(naxis=2)
    w.wcs.crpix, w.wcs.cdelt = [n / 2 + 0.5, n / 2 + 0.5], [-scale / 3600, scale / 3600]
    w.wcs.crval, w.wcs.ctype = [ra, dec], ['RA---TAN', 'DEC--TAN']
    w.pixel_shape = (n, n)
    return w


def cd_header(w):
    """w.to_header() with a CD matrix instead of PC + CDELT: AutoPhOT's relative WCS correction reads wcs.cd and
    without it fails ('No cd is present'), after which sparse u frames were rejected (AT2026agvs 2026-11-17)."""
    import numpy as np
    h = w.to_header()
    cd = np.asarray(w.wcs.get_pc()) * np.asarray(w.wcs.cdelt)[:, None]
    for k in ('PC1_1', 'PC1_2', 'PC2_1', 'PC2_2', 'CDELT1', 'CDELT2'):
        h.remove(k, ignore_missing=True)
    for i in (1, 2):
        for j in (1, 2):
            h[f'CD{i}_{j}'] = float(cd[i - 1, j - 1])
    return h


def clipped_median(a, sigma=3.0, iters=5):
    """Sky level of an image: the median of its finite pixels after clipping stars (None when it has none)."""
    import numpy as np
    v = np.asarray(a, dtype=float)
    v = v[np.isfinite(v)]
    if v.size < 100:
        return None
    for _ in range(iters):
        med = np.median(v)
        mad = 1.4826 * np.median(np.abs(v - med))
        if not mad > 0:
            break
        keep = np.abs(v - med) < sigma * mad
        if keep.all():
            break
        v = v[keep]
    return float(np.median(v))


def mask_bad_columns(data, k=6.0):
    """Columns whose noise or level stands far out from the rest (a dead / hot column: the black-and-white stripe in
    AT2026alof's SkyMapper u) set to NaN, so the other exposures fill them."""
    import numpy as np
    d = np.array(data, dtype=float)
    if d.ndim != 2 or d.shape[1] < 20:
        return d
    with np.errstate(invalid='ignore'):
        lev = np.nanmedian(d, axis=0)
        noise = np.nanmedian(np.abs(np.diff(d, axis=0)), axis=0)
    def out(x):
        med = np.nanmedian(x)
        mad = 1.4826 * np.nanmedian(np.abs(x - med))
        return np.abs(x - med) > k * mad if mad > 0 else np.zeros_like(x, dtype=bool)
    bad = out(lev) | out(noise)
    if bad.sum() < 0.05 * d.shape[1]:
        d[:, bad] = np.nan
    return d


def fetch_skymapper(ra, dec, size, dest, band, max_images=SKYMAPPER_MAX_IMAGES):
    """SkyMapper DR4 的切圖（南天，有 u）：最多 max_images 張曝光重投影到以目標為中心的格點，依各自的 ZPAPPROX 換成同一個
    零點，再以曝光時間加權平均（天光雜訊為主時權重 ∝ 曝光時間）。單張 100 s 的 u 只到 ~19 等，疊起來深一些。"""
    import io

    import numpy as np
    from astropy.io import fits
    from astropy.wcs import WCS
    if band not in 'uvgriz' or dec > 16:
        return None
    try:
        rows = skymapper_images(ra, dec, band, size)[:max_images]
    except Exception as e:
        log(f'template {band}: SkyMapper query failed ({e})')
        return None
    deg = f'{size / 60:.4f}'
    frames = []
    for x in rows:
        url = x['get_image'].split('&size=')[0] + f'&size={deg},{deg}'
        try:
            with fits.open(io.BytesIO(_get(url).content)) as hdul:
                frames.append((np.asarray(hdul[0].data, dtype='float64'), hdul[0].header.copy(),
                               float(x.get('exptime') or hdul[0].header.get('EXPTIME') or 1)))
        except Exception as e:
            log(f'template {band}: SkyMapper image {x.get("image_name") or ""} failed ({e})')
    if not frames:
        return None
    ref_data, ref_head, ref_t = frames[0]
    zp_ref = ref_head.get('ZPAPPROX')
    planes, weights = [ref_data], [ref_t]
    try:
        from reproject import reproject_interp
    except ImportError:
        reproject_interp = None
        log(f'template {band}: reproject not installed; using one SkyMapper exposure')
    if reproject_interp is not None:
        # 每張切圖只有那張 CCD 上的部分：目標靠 CCD 邊時第一張可能只有 1′（AT 2026ajby u 2026-11-17）。
        # 全部投影到以目標為中心、size 見方的格點，各張互補成整個方框。
        ref_head = ref_head.copy()
        out_wcs = target_grid(ra, dec, size, SKYMAPPER_SCALE)
        n = out_wcs.pixel_shape[0]
        for k in [k for k in list(ref_head) if k[:2] in ('CD', 'PC', 'PV') or k[:4] in ('CRPI', 'CRVA', 'CDEL', 'CTYP',
                                                                                       'CUNI', 'NAXI', 'A_', 'B_', 'AP_', 'BP_')]:
            del ref_head[k]
        ref_head.update(cd_header(out_wcs))
        planes, weights = [], []
        skies = []
        for data, head, t in frames:
            arr, _ = reproject_interp((mask_bad_columns(data), WCS(head)), out_wcs, shape_out=(n, n))
            zp = head.get('ZPAPPROX')
            arr = arr * (10 ** (0.4 * (zp_ref - zp)) if zp and zp_ref else 1.0)
            sky = clipped_median(arr)
            # each SkyMapper exposure has its own sky level: put them all on zero, or the mosaic shows steps where
            # the CCDs meet (AT2026alof u, 2026-12-02); the common level is added back after combining
            if sky is not None:
                arr = arr - sky
                skies.append(sky)
            planes.append(arr)
            weights.append(t)
    cube = np.stack(planes)
    w = np.asarray(weights)[:, None, None] * np.isfinite(cube)
    with np.errstate(invalid='ignore', divide='ignore'):
        data = np.nansum(np.nan_to_num(cube) * w, axis=0) / w.sum(axis=0)
    data[w.sum(axis=0) == 0] = np.nan
    if reproject_interp is not None and skies:
        data = data + float(np.median(skies))
    total = float(sum(weights))
    head = ref_head
    head['NCOMBINE'] = (len(planes), 'SkyMapper exposures combined (Kinder)')
    head['LIVETIME'] = (total, 'total exposure of the combined SkyMapper frames [s]')
    head['GAIN'] = (float(head.get('GAIN') or 1) * total / ref_t, 'effective gain of the weighted mean')
    head['FILTER'] = band
    out = Path(dest) / f'skymapper_{band}_band_template.fits'
    fits.PrimaryHDU(data.astype('float32'), head).writeto(out, overwrite=True)
    log(f'template {band}: SkyMapper {len(planes)} exposure(s), {total:g} s in all')
    return out


FETCH = {'panstarrs': fetch_panstarrs, 'legacy': fetch_legacy, 'sdss': fetch_sdss, 'skymapper': fetch_skymapper}


# ── the picker that replaces AutoPhOT's download_panstarrs_template ───────────

def _folder(template_folder, band):
    return Path(template_folder) / f'{band}_template'


def _marker(folder):
    try:
        return json.loads((folder / MARKER).read_text())
    except (OSError, ValueError):
        return None


def pick(ra, dec, size, template_folder, band, fetch=None, autophot_fns=None, force=None):
    """每個波段依 SURVEYS 的順序下載，第一個在目標周圍有 ≥ GOOD_FRACTION × size 資料的就用，都不夠就用最大的。
    force（巡天名）：先試它，有 ≥ MIN_FORCE_SIDE 就用（自動測光拿另一個巡天再做一次，比較哪個減得好）。
    回傳 <band>_template/<巡天>_<band>_band_template.fits，或 None（沒有任何巡天有這個波段）。"""
    fetch = fetch or FETCH
    autophot_fns = autophot_fns or {}
    band = str(band).strip()
    size = float(size)
    folder = _folder(template_folder, band)
    mk = _marker(folder)
    if (mk and mk.get('version', 1) >= MARKER_VERSION and mk.get('size') == size and mk.get('force') == force
            and (folder / mk.get('file', '')).is_file()):
        log(f'template {band}: {LABELS.get(mk["survey"], mk["survey"])} as before ({mk["side"]:.1f}′ around the target)')
        return str(folder / mk['file'])

    order = tuple(SURVEYS.get(band.lower(), OTHER_BANDS))
    if force in FETCH:
        order = (force,) + tuple(x for x in order if x != force)
    best = None                                       # (side, survey, path, tmpdir)
    tmps = []
    force_gap = False                                 # the forced survey has an image here, but no data at the target
    timings = {}                                      # survey -> seconds its download took (kept in the marker)
    try:
        for survey in order:
            tmp = Path(tempfile.mkdtemp(prefix=f'kinder-tpl-{band}-'))
            tmps.append(tmp)
            fn = fetch[survey]
            kwargs = {'autophot_fn': autophot_fns[survey]} if survey in autophot_fns else {}
            t0 = time.monotonic()
            try:
                path = fn(ra, dec, size, tmp, band, **kwargs)
            except Exception as e:
                log(f'template {band}: {LABELS.get(survey, survey)} failed ({e})')
                path = None
            took = round(time.monotonic() - t0, 1)
            timings[survey] = took
            if took >= 1:
                log(f'template {band}: {LABELS.get(survey, survey)} download took {took:.0f} s'
                    + ('' if path else ' (nothing usable)'))
            if not path or not Path(path).is_file():
                continue
            try:
                side = usable_side(path, ra, dec)
            except Exception as e:
                log(f'template {band}: could not measure the {LABELS.get(survey, survey)} cutout ({e})')
                continue
            log(f'template {band}: {LABELS.get(survey, survey)} has {side:.1f}′ of data around the target')
            if survey == force and side <= 0:
                force_gap = True
            if best is None or side > best[0]:
                best = (side, survey, Path(path))
            if side >= GOOD_FRACTION * size or (survey == force and side >= MIN_FORCE_SIDE):
                best = (side, survey, Path(path))
                break
        if best is None:
            log(f'template {band}: no survey has this band here; measured without template subtraction')
            return None
        side, survey, path = best
        if side < GOOD_FRACTION * size and not (survey == force and side >= MIN_FORCE_SIDE):
            log(f'template {band}: none reaches {GOOD_FRACTION * size:.1f}′; using {LABELS.get(survey, survey)} ({side:.1f}′)')
        for old in (folder, Path(template_folder) / f'{band}p_template'):   # 換巡天：舊模板和 AutoPhOT 的衍生檔都清掉
            if old.is_dir():
                shutil.rmtree(old)
        folder.mkdir(parents=True, exist_ok=True)
        name = f'{survey}_{band}_band_template.fits'
        shutil.copyfile(path, folder / name)
        (folder / MARKER).write_text(json.dumps({'version': MARKER_VERSION, 'survey': survey, 'size': size, 'side': round(side, 2), 'file': name,
                                                 'force': force, 'force_gap': force_gap and survey != force,
                                                 'tried': list(order[:order.index(survey) + 1]),
                                                 'timings': timings}))
        log(f'template {band}: using {LABELS.get(survey, survey)}')
        return str(folder / name)
    finally:
        for t in tmps:
            shutil.rmtree(t, ignore_errors=True)


def install(templates_module, force=None, bands=None):
    """AutoPhOT 的下載迴圈（download_templates: panstarrs）每個波段呼叫 download_panstarrs_template：換成 pick()。
    force：{波段: 巡天}，那些波段先試指定的巡天。
    bands：這次要量的全部波段。第一次被呼叫時，所有波段同時開始下載（Legacy 一張 10′ 要好幾分鐘），
    AutoPhOT 之後逐一問到的波段只等自己那份。"""
    import threading
    from concurrent.futures import ThreadPoolExecutor
    originals = {'panstarrs': templates_module.download_panstarrs_template,
                 'sdss': templates_module.download_sdss_template}
    force = dict(force or {})
    bands = [str(b).strip() for b in (bands or []) if str(b).strip()]
    futures, lock = {}, threading.Lock()
    pool = ThreadPoolExecutor(max_workers=max(1, len(bands))) if len(bands) > 1 else None

    def one(ra, dec, size, template_folder, band):
        return pick(ra, dec, size, template_folder, band, autophot_fns=originals, force=force.get(band))

    def download(ra, dec, size, template_folder, band='r'):
        band = str(band).strip()
        if pool is None:
            return one(ra, dec, size, template_folder, band)
        with lock:
            if not futures:
                log(f'templates: downloading {" ".join(bands)} at the same time')
                for b in bands:
                    futures[b] = pool.submit(one, ra, dec, size, template_folder, b)
            f = futures.get(band) or futures.setdefault(band, pool.submit(one, ra, dec, size, template_folder, band))
        if not f.done():
            log(f'templates: waiting for the {band} template ({", ".join(b for b, x in futures.items() if not x.done())} '
                'still downloading)')
        return f.result()

    templates_module.download_panstarrs_template = download
    return download


# ── telescope.yml and the Gaia catalogue cache ────────────────────────────────

TEMPLATE_TELESCOPES = {
    'LEGACY': ('SURVEY', {'Name': 'LEGACY+SURVEY', 'airmass': 'not_given_by_user', 'date': 'not_given_by_user',
                          'exptime': 'not_given_by_user', 'filter_key_0': 'FILTER', 'gain': 'not_given_by_user',
                          'mjd': 'not_given_by_user', 'pixel_scale': 0.262, 'readnoise': 'not_given_by_user',
                          'saturate': 'not_given_by_user'}, 'griz'),
    'SDSS': ('Imaging', {'Name': 'SDSS+Imaging', 'airmass': 'not_given_by_user', 'date': 'DATE-OBS', 'exptime': 'EXPTIME',
                         'filter_key_0': 'FILTER', 'gain': 'GAIN', 'mjd': 'MJD-OBS', 'pixel_scale': 0.396,
                         'readnoise': 'not_given_by_user', 'saturate': 'not_given_by_user'}, 'ugriz'),
    'SkyMapper': ('SG_32_Det', {'Name': 'SkyMapper+SG_32_Det', 'airmass': 'AIRMASS', 'date': 'DATE-OBS',
                                'exptime': 'EXPTIME', 'filter_key_0': 'FILTER', 'gain': 'GAIN', 'mjd': 'MJD-OBS',
                                'pixel_scale': 0.5, 'readnoise': 5, 'saturate': 'SATURATE'}, 'uvgriz'),
}
LOCATION = {'alt': None, 'lat': None, 'lon': None, 'name': None}


class TelescopeYml:
    """Hold the shared <wdir>/.telescope.lock (the one Kinder's sync_telescope_yml takes) while telescope.yml is read
    and rewritten, and write it whole: a temporary file in the same folder, then os.replace. Three runs writing it at
    once left 'lat: n' + 'll' in it on 2026-11-18 and every run after failed to read it."""

    def __init__(self, path):
        self.path = Path(path)
        self._fh = None

    def __enter__(self):
        import fcntl
        self._fh = open(self.path.parent / '.telescope.lock', 'a')
        fcntl.flock(self._fh, fcntl.LOCK_EX)
        return self

    def write_text(self, text):
        try:
            mode = self.path.stat().st_mode & 0o777
        except OSError:
            mode = 0o644
        fd, tmp = tempfile.mkstemp(prefix='.telescope.yml.', suffix='.tmp', dir=str(self.path.parent))
        try:
            with os.fdopen(fd, 'w') as fh:
                fh.write(text)
            os.chmod(tmp, mode)                              # mkstemp makes 0600; keep the file's own mode
            os.replace(tmp, self.path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise

    def __exit__(self, *exc):
        import fcntl
        fcntl.flock(self._fh, fcntl.LOCK_UN)
        self._fh.close()
        return False


def merge_yml(base, new):
    """new over base, recursively; what only base has stays."""
    out = dict(base)
    for k, v in new.items():
        out[k] = merge_yml(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


class _AtomicFile(io.StringIO):
    """What open(<telescope.yml>, 'w') gives AutoPhOT's prepare module: collects the text and, on close, under the
    lock, merges it into the file as it is then. AutoPhOT writes back the whole document it read earlier; between its
    read and its write another run may have added an entry, which a plain write erased (North Zeiss-600, 2026-11-18).
    AutoPhOT only adds or updates entries, so nothing the file has is dropped."""

    def __init__(self, path):
        super().__init__()
        self._path = path

    def close(self):
        if not self.closed:
            import yaml
            text = self.getvalue()
            with TelescopeYml(self._path) as t:
                try:
                    new = yaml.safe_load(text)
                    cur = yaml.safe_load(Path(self._path).read_text()) if Path(self._path).is_file() else {}
                    if isinstance(new, dict) and isinstance(cur, dict):
                        text = yaml.safe_dump(merge_yml(cur, new), default_flow_style=False, sort_keys=False,
                                              allow_unicode=True)
                except Exception:
                    pass                                     # unreadable either way: write what AutoPhOT gave
                t.write_text(text)
        super().close()


def atomic_telescope_writes(module):
    """Give `module` (AutoPhOT's prepare) an open() that writes telescope.yml whole and under the shared lock;
    everything else goes to the real open. Returns True when installed."""
    import builtins
    if getattr(getattr(module, 'open', None), 'kinder_atomic', False):
        return False
    real = builtins.open

    def _open(file, mode='r', *args, **kwargs):
        if (isinstance(file, (str, os.PathLike)) and os.path.basename(os.fspath(file)) == 'telescope.yml'
                and 'w' in mode and 'b' not in mode):
            return _AtomicFile(os.fspath(file))
        return real(file, mode, *args, **kwargs)
    _open.kinder_atomic = True
    module.open = _open
    return True


def ensure_telescope_bands(yml_path):
    """telescope.yml 裡模板巡天的條目：沒有就加，缺的波段對照補上。改了回傳 True。"""
    p = Path(yml_path)
    if not p.parent.is_dir():
        return False
    with TelescopeYml(p) as yml:
        return _ensure_telescope_bands(p, yml)


def _ensure_telescope_bands(p, yml):
    import yaml
    doc = (yaml.safe_load(p.read_text()) if p.is_file() else None) or {}
    changed = False
    for tel, (inst, entry, bands) in TEMPLATE_TELESCOPES.items():
        t = doc.setdefault(tel, {})
        insts = t.setdefault('INSTRUME', {})
        e = insts.get(inst)
        if not isinstance(e, dict):
            insts[inst] = e = dict(entry)
            changed = True
        for b in bands:
            if b not in e:
                e[b] = b
                changed = True
        if 'location' not in t:
            t['location'] = dict(LOCATION)
            changed = True
    if changed:
        yml.write_text(yaml.safe_dump(doc, default_flow_style=False, sort_keys=True))
    return changed


def purge_stale_sdss(wdir):
    """SDSS catalogues AutoPhOT cached without u photometry: the DR16 quasar table it picked before the Kinder patch
    to catalog._select_sdss_vizier_table (AT 2026ajby 2026-11-17). Removed so the next run queries again."""
    import csv
    root = Path(wdir) / 'catalog_queries' / 'sdss'
    gone = []
    if not root.is_dir():
        return gone
    for f in root.rglob('*.csv'):
        try:
            with open(f, newline='') as fh:
                head = next(csv.reader(fh), [])
        except (OSError, StopIteration):
            continue
        if head and 'umag' not in head and 'u' not in head:
            f.unlink()
            gone.append(f.name)
    if gone:
        log(f'removed {len(gone)} cached SDSS catalogue(s) without u photometry')
    return gone


def purge_stale_gaia(wdir, column='SdssStd_mag_u'):
    """AutoPhOT 存下來、卻沒有 Gaia XP 合成測光（column）的 Gaia 星表快取：刪掉，下次重查。回傳刪掉的檔名。"""
    root = Path(wdir) / 'catalog_queries' / 'gaia'
    gone = []
    if not root.is_dir():
        return gone
    for f in root.rglob('*.csv'):
        try:
            with open(f, encoding='utf-8', errors='replace') as fh:
                head = fh.readline()
        except OSError:
            continue
        if column not in head.split(','):
            try:
                f.unlink()
                gone.append(f.name)
            except OSError:
                pass
    if gone:
        log(f'Gaia catalogue cache without XP synthetic photometry removed ({len(gone)}): queried again')
    return gone


GAIA_TAP = 'https://gea.esac.esa.int/tap-server/tap/sync'


def gaia_cached(wdir, target):
    """A Gaia catalogue with XP synthetic photometry is already cached for this target (AutoPhOT then does not ask
    the archive): <wdir>/catalog_queries/gaia/<target>/*.csv with the SDSS-u column."""
    root = Path(wdir) / 'catalog_queries' / 'gaia' / str(target or '').lower()
    for f in root.glob('*.csv') if root.is_dir() else []:
        try:
            with open(f, encoding='utf-8', errors='replace') as fh:
                if 'SdssStd_mag_u' in fh.readline().strip().split(','):
                    return True
        except OSError:
            pass
    return False


VIZIER_MIRRORS = ('https://vizier.cfa.harvard.edu', 'https://vizier.cds.unistra.fr', 'https://vizier.iucaa.in')


def gaia_synth_csv(ra, dec, radius_deg, bands, out, timeout=30, rounds=3):
    """Gaia DR3 synthetic SDSS photometry (I/360/syntphot) around (ra, dec) as an AutoPhOT custom catalogue CSV
    (ra, dec, <band>, <band>_err); the number of stars written, 0 when no mirror answers. Used when the Gaia archive
    itself refuses (HTTP 429, AT2026alof u 2026-12-02)."""
    import csv
    import math
    import urllib.parse
    import urllib.request
    bands = [b for b in bands if b in 'ugriz']
    if not bands:
        return 0
    cols = ['RA_ICRS', 'DE_ICRS'] + [c for b in bands for c in (f'{b}mag', f'F{b}', f'e_F{b}', f'{b}Flag')]
    q = urllib.parse.urlencode({'-source': 'I/360/syntphot', '-c': f'{ra:.6f} {dec:+.6f}', '-c.rd': f'{radius_deg:.4f}',
                                '-out.max': '20000', '-out': ','.join(cols)})
    import time
    tries = [(h, n) for n in range(rounds) for h in VIZIER_MIRRORS]    # a mirror that fails once often answers a minute later
    for host, n in tries:
        if n and host == VIZIER_MIRRORS[0]:
            time.sleep(20 * n)
        try:
            with urllib.request.urlopen(f'{host}/viz-bin/asu-tsv?{q}', timeout=timeout) as r:
                text = r.read().decode('utf-8', 'replace')
        except Exception as e:
            print(f'[web] Gaia synthetic photometry: {host} failed ({type(e).__name__}: {e})', flush=True)
            continue
        lines = [ln for ln in text.splitlines() if ln and not ln.startswith('#')]
        if len(lines) < 3 or not lines[0].startswith('RA_ICRS'):
            print(f'[web] Gaia synthetic photometry: {host} sent no table', flush=True)
            continue
        head = lines[0].split('\t')
        rows = []
        for ln in lines[3:]:
            v = dict(zip(head, (x.strip() for x in ln.split('\t'))))
            row = {'ra': v.get('RA_ICRS'), 'dec': v.get('DE_ICRS')}
            for b in bands:
                try:
                    f, ef, m = float(v[f'F{b}']), float(v[f'e_F{b}']), float(v[f'{b}mag'])
                except (KeyError, ValueError):
                    row[b] = row[f'{b}_err'] = ''
                    continue
                ok = f > 0 and ef > 0 and v.get(f'{b}Flag', '1') in ('1', '')
                row[b], row[f'{b}_err'] = (f'{m:.4f}', f'{2.5 / math.log(10) * ef / f:.4f}') if ok else ('', '')
            if row['ra'] and any(row[b] for b in bands):
                rows.append(row)
        if not rows:
            continue
        with open(out, 'w', newline='') as fh:
            w = csv.DictWriter(fh, ['ra', 'dec'] + [c for b in bands for c in (b, f'{b}_err')])
            w.writeheader()
            w.writerows(rows)
        return len(rows)
    return 0


def gaia_reachable(timeout=20):
    """(ok, why): does the Gaia archive answer a one-row ADQL query? It was down for the DR4 release
    (2026-11-25 → 12-02) and answered with an HTML page, which AutoPhOT read as an ADQL syntax error and stopped the
    whole run on."""
    import urllib.parse
    import urllib.request
    q = urllib.parse.urlencode({'REQUEST': 'doQuery', 'LANG': 'ADQL', 'FORMAT': 'csv',
                                'QUERY': 'SELECT TOP 1 source_id FROM gaiadr3.gaia_source'})
    try:
        with urllib.request.urlopen(f'{GAIA_TAP}?{q}', timeout=timeout) as r:
            body = r.read(400).decode('utf-8', 'replace')
    except Exception as e:
        return False, f'{type(e).__name__}: {e}'[:160]
    if body.lstrip().lower().startswith('source_id'):
        return True, ''
    return False, 'it answers with a web page, not data (maintenance?)'
