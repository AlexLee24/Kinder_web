"""Pipeline › DATA: how many calibrated Lulin frames there are, by filter, camera and year, and where they live.

The reduction pipeline writes Calibrated_Science on this server (calibrated_dir, see config.py); the NAS backup bot
moves target folders whose newest frame is 60 days old to the lab NAS, below NAS_PATH, keeping the same layout. So
the frames are split between two places, and this counts both: each FITS once, from its file name

    Calibrated_<target>_D<yyyy-mm-dd>T<hhmmss>_T<hhmmss>_<filter>_<filter name>_<LOT|SLT>_<camera>_bin1_…_<exp>sec_MJD….fits

(older LOT frames write _D<date>_T<hh:mm:ss.ss>_<filter>_LOT_-<camera>_…). Nothing is opened or moved: a scan
only lists folders. The NAS is mounted the way the NAS backup bot mounts it, and unmounted again unless that bot
is running and needs it. The result is saved as JSON for the page; the routine 'data_stats' refreshes it daily.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from app.paths import DATA_DIR

logger = logging.getLogger(__name__)

STATS_FILE = DATA_DIR / 'pipeline' / 'data_stats.json'
WHERE = ('studio', 'nas')
WHERE_LABELS = {'studio': 'Studio', 'nas': 'NAS'}

_DATE = re.compile(r'_D(\d{4})-(\d\d)-(\d\d)[T_]')
_EXP = re.compile(r'_(\d+(?:\.\d+)?)sec')
_FITS = ('.fits', '.fit', '.fts', '.fits.fz')

#: Sloan filters are written up/gp/rp/ip/zp in the names; everything else keeps its own name.
FILTER_LABELS = {'up': "u'", 'gp': "g'", 'rp': "r'", 'ip': "i'", 'zp': "z'", 'no-filter': 'Clear'}
FILTER_ORDER = ["u'", "g'", "r'", "i'", "z'", 'U', 'B', 'V', 'R', 'I', 'Clear']
CAMERA_ORDER = ['Sophia', 'DZ936', 'DU934P']


def camera_label(raw: str) -> str:
    """'Andor-DU934P-BEX2-DD-CCD-26868' → 'DU934P', 'SOPHIA-2048BX-…' → 'Sophia', '-ASI533MM-Pro' → 'ASI533MM'."""
    s = raw.strip('-_').upper()
    if s.startswith('SOPHIA'):
        return 'Sophia'
    for model in ('DU934P', 'DZ936'):
        if model in s:
            return model
    m = re.match(r'(?:ANDOR-|ZWO-)?([A-Z0-9]+)', s)
    return m.group(1) if m else (raw or 'Unknown')


def parse(name: str) -> dict | None:
    """Telescope, camera, filter, year, night and exposure from a calibrated frame's file name, or None."""
    m = _DATE.search(name)
    if not m:
        return None
    tokens = name[m.end():].split('_')
    tel_i = next((i for i, t in enumerate(tokens) if t in ('LOT', 'SLT')), None)
    if tel_i is None or tel_i < 2:
        return None
    # tokens: <hhmmss…>, [T<hhmmss>], <filter>, [<filter name>…], <LOT|SLT>, <camera…>, bin…
    i = 1
    while i < tel_i and re.fullmatch(r'T?\d{6}(?:\.\d+)?', tokens[i]):
        i += 1
    if i >= tel_i:
        return None
    filt = tokens[i]
    cam_tokens = []
    for t in tokens[tel_i + 1:]:
        if re.fullmatch(r'bin\d+', t):
            break
        cam_tokens.append(t)
    exp = _EXP.search(name)
    return {
        'tel': tokens[tel_i],
        'cam': camera_label('_'.join(cam_tokens)),
        'filter': FILTER_LABELS.get(filt, filt),
        'year': int(m.group(1)),
        'night': f'{m.group(1)}-{m.group(2)}-{m.group(3)}',
        'exp': float(exp.group(1)) if exp else 0.0,
    }


def _is_fits(name: str) -> bool:
    low = name.lower()
    return any(low.endswith(e) for e in _FITS)


def scan_root(root: Path) -> dict:
    """{'rows': {(tel, cam, filter, year): [frames, exposure s, {nights}, {targets}]}, 'files', 'unparsed', …}."""
    rows: dict = defaultdict(lambda: [0, 0.0, set(), set()])
    files = unparsed = 0
    samples = []
    first = last = None
    for target in sorted(os.listdir(root)):
        tdir = root / target
        if not tdir.is_dir():
            continue
        for dirpath, _dirs, names in os.walk(tdir):
            for name in names:
                if not _is_fits(name):
                    continue
                files += 1
                p = parse(name)
                if not p:
                    unparsed += 1
                    if len(samples) < 5:
                        samples.append(name)
                    continue
                r = rows[(p['tel'], p['cam'], p['filter'], p['year'])]
                r[0] += 1
                r[1] += p['exp']
                r[2].add(p['night'])
                r[3].add(target)
                first = p['night'] if first is None or p['night'] < first else first
                last = p['night'] if last is None or p['night'] > last else last
    return {'rows': rows, 'files': files, 'unparsed': unparsed, 'unparsed_samples': samples,
            'first': first, 'last': last}


def _studio_root() -> Path | None:
    from app.services.pipeline import config
    p = config.paths().get('calibrated_dir')
    return Path(p) if p else None


def _nas_root():
    """(Calibrated_Science on the NAS, unmount) — unmount() is a no-op unless this call mounted the share and the
    NAS backup bot is not running on it. Raises RuntimeError with the reason when the NAS is not reachable."""
    from app.services.bots import nas_backup as nb
    problem = nb.setup_problem()
    if problem:
        raise RuntimeError(problem)
    s = nb.settings()
    mp, ours = nb.mount(s)
    base = Path(mp) / s['sub'] if s['sub'] else Path(mp)

    def unmount():
        if not ours:
            return
        try:
            from app.services.jobs import routines
            if routines.is_running('nas_backup'):
                return                                  # the bot found our mount and is moving files on it
        except Exception:
            pass
        nb.unmount(mp)
    return base / 'Calibrated_Science', unmount


def refresh() -> dict:
    """Scan both places and save the result; returns a short summary (the routine's step result)."""
    t0 = time.monotonic()
    out = {'generated': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'where': {}, 'rows': []}
    for where in WHERE:
        info = {'ok': False, 'path': '', 'error': ''}
        unmount = None
        try:
            if where == 'studio':
                root = _studio_root()
                if not root or not root.is_dir():
                    raise RuntimeError(f'No calibrated folder at {root}.')
            else:
                root, unmount = _nas_root()
                if not root.is_dir():
                    raise RuntimeError(f'No Calibrated_Science on the NAS ({root}).')
            info['path'] = str(root)
            res = scan_root(root)
            info.update(ok=True, files=res['files'], unparsed=res['unparsed'],
                        unparsed_samples=res['unparsed_samples'], first=res['first'], last=res['last'],
                        targets=len(set().union(*(r[3] for r in res['rows'].values()))) if res['rows'] else 0)
            for (tel, cam, filt, year), (n, exp, nights, targets) in res['rows'].items():
                out['rows'].append({'where': where, 'tel': tel, 'cam': cam, 'filter': filt, 'year': year,
                                    'frames': n, 'exp_h': round(exp / 3600, 3), 'nights': sorted(nights),
                                    'targets': sorted(targets)})
        except Exception as e:
            logger.warning('data stats: %s scan failed: %s', where, e)
            info['error'] = str(e)[:300]
        finally:
            if unmount:
                unmount()
        out['where'][where] = info
    out['secs'] = round(time.monotonic() - t0, 1)
    STATS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATS_FILE.with_suffix('.tmp')
    tmp.write_text(json.dumps(out))
    tmp.replace(STATS_FILE)
    done = {w: out['where'][w].get('files', 0) for w in WHERE if out['where'][w]['ok']}
    failed = {w: out['where'][w]['error'] for w in WHERE if not out['where'][w]['ok']}
    if failed and not done:
        return {'error': '; '.join(f'{WHERE_LABELS[w]}: {e}' for w, e in failed.items())}
    return {**{f'{w}_frames': n for w, n in done.items()}, **({'failed': ', '.join(failed)} if failed else {})}


def load() -> dict | None:
    try:
        return json.loads(STATS_FILE.read_text())
    except (OSError, ValueError):
        return None


# ── tables for the page ─────────────────────────────────────────────────────────────────────────────────────

def _order(values, preferred):
    return sorted(values, key=lambda v: (preferred.index(v) if v in preferred else len(preferred), str(v)))


def _cell():
    return {'frames': 0, 'exp_h': 0.0, 'nights': set(), 'targets': set()}


def _add(cell, r):
    cell['frames'] += r['frames']
    cell['exp_h'] += r['exp_h']
    cell['nights'].update(r['nights'])
    cell['targets'].update(r['targets'])


def _done(cell):
    return {'frames': cell['frames'], 'exp_h': round(cell['exp_h'], 1), 'nights': len(cell['nights']),
            'targets': len(cell['targets'])}


def instruments(rows) -> list:
    """[(tel, cam)] in a fixed order: LOT first, then SLT; main cameras before guests."""
    pairs = {(r['tel'], r['cam']) for r in rows}
    return sorted(pairs, key=lambda p: (0 if p[0] == 'LOT' else 1, CAMERA_ORDER.index(p[1]) if p[1] in CAMERA_ORDER else 9, p[1]))


def pivot(rows, row_key, col_key, row_order=None, col_order=None) -> dict:
    """{'rows': [label…], 'cols': [label…], 'cells': {(r, c): cell}, 'row_tot', 'col_tot', 'total'}."""
    cells, rt, ct, tot = defaultdict(_cell), defaultdict(_cell), defaultdict(_cell), _cell()
    for r in rows:
        a, b = row_key(r), col_key(r)
        _add(cells[(a, b)], r)
        _add(rt[a], r)
        _add(ct[b], r)
        _add(tot, r)
    rlabels = row_order(list(rt)) if row_order else sorted(rt)
    clabels = col_order(list(ct)) if col_order else sorted(ct)
    return {'rows': rlabels, 'cols': clabels, 'cells': {k: _done(v) for k, v in cells.items()},
            'row_tot': {k: _done(v) for k, v in rt.items()}, 'col_tot': {k: _done(v) for k, v in ct.items()},
            'total': _done(tot)}


def tables(stats: dict, where: str = 'all') -> dict:
    """The DATA page's tables for one place ('studio', 'nas') or both ('all')."""
    rows = [r for r in (stats or {}).get('rows', []) if where == 'all' or r['where'] == where]
    inst = instruments(rows)
    inst_label = {p: f'{p[0]} · {p[1]}' for p in inst}
    inst_order = lambda labels: [inst_label[p] for p in inst if inst_label[p] in labels]  # noqa: E731
    filt_order = lambda labels: _order(labels, FILTER_ORDER)  # noqa: E731
    by_inst = lambda r: inst_label[(r['tel'], r['cam'])]  # noqa: E731
    out = {
        'year_inst': pivot(rows, lambda r: r['year'], by_inst, None, inst_order),
        'filter_inst': pivot(rows, lambda r: r['filter'], by_inst, filt_order, inst_order),
        'per_inst': [],
        'where_year': pivot([r for r in (stats or {}).get('rows', [])], lambda r: r['year'],
                            lambda r: WHERE_LABELS[r['where']], None, lambda ls: [WHERE_LABELS[w] for w in WHERE if WHERE_LABELS[w] in ls]),
        'total': pivot(rows, lambda r: 0, lambda r: 0)['total'],
    }
    for p in inst:
        sub = [r for r in rows if (r['tel'], r['cam']) == p]
        out['per_inst'].append({'label': inst_label[p], 'tel': p[0], 'cam': p[1],
                                'table': pivot(sub, lambda r: r['year'], lambda r: r['filter'], None, filt_order)})
    return out
