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
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from app.paths import DATA_DIR

logger = logging.getLogger(__name__)

STATS_FILE = DATA_DIR / 'pipeline' / 'data_stats.json'
TARGETS_FILE = DATA_DIR / 'pipeline' / 'data_targets.json'      # per target: filters × nights, for the search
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
    """{'rows': {(tel, cam, filter, year): [frames, exposure s, {nights}, {targets}]},
        'targets': {target: {(tel, cam, filter, night): [frames, exposure s]}}, 'files', 'unparsed', …}."""
    rows: dict = defaultdict(lambda: [0, 0.0, set(), set()])
    tindex: dict = defaultdict(lambda: defaultdict(lambda: [0, 0.0]))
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
                t = tindex[target][(p['tel'], p['cam'], p['filter'], p['night'])]
                t[0] += 1
                t[1] += p['exp']
                first = p['night'] if first is None or p['night'] < first else first
                last = p['night'] if last is None or p['night'] > last else last
    return {'rows': rows, 'targets': tindex, 'files': files, 'unparsed': unparsed, 'unparsed_samples': samples,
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
    targets = []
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
            for (tel, cam, filt, year), (n, exp, nights, tnames) in res['rows'].items():
                out['rows'].append({'where': where, 'tel': tel, 'cam': cam, 'filter': filt, 'year': year,
                                    'frames': n, 'exp_h': round(exp / 3600, 3), 'nights': sorted(nights),
                                    'targets': sorted(tnames)})
            for name, cells in res['targets'].items():
                targets.append({'name': name, 'where': where, 'path': str(root / name),
                                'items': sorted(([tel, cam, filt, night, n, round(exp, 1)]
                                                 for (tel, cam, filt, night), (n, exp) in cells.items()),
                                                key=lambda x: (x[3], x[0], x[1], x[2]))})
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
    # A place that could not be scanned keeps its previous targets, so a NAS that is offline for a day does not
    # empty the search.
    failed_now = {w for w in WHERE if not out['where'][w]['ok']}
    if failed_now:
        old = _load_targets()
        targets += [t for t in old.get('targets', []) if t.get('where') in failed_now]
    tmp = TARGETS_FILE.with_suffix('.tmp')
    tmp.write_text(json.dumps({'generated': out['generated'], 'targets': targets}, separators=(',', ':')))
    tmp.replace(TARGETS_FILE)
    _targets_cache.clear()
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


# ── target search ─────────────────────────────────────────────────────────────────────────────────────────

_targets_cache: dict = {}
ITEM_KEYS = ('tel', 'cam', 'filter', 'night', 'frames', 'exp_s')


def _load_targets() -> dict:
    try:
        mtime = TARGETS_FILE.stat().st_mtime
    except OSError:
        return {}
    if _targets_cache.get('mtime') != mtime:
        try:
            _targets_cache.update(mtime=mtime, data=json.loads(TARGETS_FILE.read_text()))
        except (OSError, ValueError):
            return {}
    return _targets_cache['data']


def _norm(s: str) -> str:
    return re.sub(r'[^a-z0-9]', '', (s or '').lower())


def _bare(s: str) -> str:
    """'AT 2026afqt', 'SN2026afqt', '2026afqt' → '2026afqt' (TNS prefixes are often left off in folder names)."""
    return re.sub(r'^(at|sn|tde|frb|grb|ep)(?=\d)', '', _norm(s))


def _matches(name: str, q: str) -> bool:
    if not q:
        return True
    n, nq = _norm(name), _norm(q)
    return nq in n or (_bare(q) and _bare(q) in _bare(name))


def _key(name: str) -> str:
    """One target, however its folders are spelled: 'SN2025wny', '2025wny' and 'SN 2025wny' are the same."""
    return _bare(name) or _norm(name)


def _display(entries) -> str:
    """The folder name with the most frames stands for the target."""
    return max(entries, key=lambda e: (sum(i[4] for i in e['items']), e['name']))['name']


def _summary(name, entries):
    items = [dict(zip(ITEM_KEYS, i)) for e in entries for i in e['items']]
    nights = sorted({i['night'] for i in items})
    return {
        'name': name,
        'where': [w for w in WHERE if any(e['where'] == w for e in entries)],
        'instruments': sorted({f"{i['tel']} · {i['cam']}" for i in items}),
        'filters': _order({i['filter'] for i in items}, FILTER_ORDER),
        'frames': sum(i['frames'] for i in items),
        'exp_h': round(sum(i['exp_s'] for i in items) / 3600, 2),
        'nights': len(nights), 'first': nights[0] if nights else '', 'last': nights[-1] if nights else '',
    }


#: Search orders: key → (label, sort key, newest/largest first).
SORTS = {
    'newest': ('Newest', lambda r: (r['last'], r['name']), True),
    'oldest': ('Oldest', lambda r: (r['first'], r['name']), False),
    'name': ('Name A–Z', lambda r: (_key(r['name']), r['name']), False),
    'frames': ('Most frames', lambda r: (r['frames'], r['last']), True),
    'nights': ('Most nights', lambda r: (r['nights'], r['frames']), True),
    'exposure': ('Most exposure', lambda r: (r['exp_h'], r['frames']), True),
}


def search(q='', tel='', filt='', year='', where='', limit=20, offset=0, sort='newest') -> dict:
    """Targets whose folder name holds q (spaces, case and AT/SN prefixes ignored), narrowed by telescope,
    filter, year and place; in the order `sort` names (SORTS), `limit` at a time from `offset`.
    {'results': [...], 'total': n, 'offset', 'generated'}."""
    data = _load_targets()
    by_name = defaultdict(list)
    for t in data.get('targets', []):
        if where and t['where'] != where:
            continue
        if not _matches(t['name'], q):
            continue
        items = [i for i in t['items'] if (not tel or i[0] == tel) and (not filt or i[2] == filt)
                 and (not year or i[3].startswith(str(year)))]
        if items:
            by_name[_key(t['name'])].append({**t, 'items': items})
    rows = [_summary(_display(es), es) for es in by_name.values()]
    _label, key, reverse = SORTS.get(sort) or SORTS['newest']
    rows.sort(key=key, reverse=reverse)
    offset = max(0, int(offset or 0))
    return {'results': rows[offset:offset + limit], 'total': len(rows), 'offset': offset,
            'generated': data.get('generated')}


#: Leader Board orders: key → (label, sort key, largest/latest first).
TOP_BY = {
    'frames': ('Frames', lambda r: (r['frames'], r['last']), True),
    'nights': ('Nights', lambda r: (r['nights'], r['frames']), True),
    'exp_h': ('Exposure', lambda r: (r['exp_h'], r['frames']), True),
    'filters': ('Filters', lambda r: (len(r['filters']), r['frames']), True),
    'span': ('Longest followed', lambda r: (_days(r['first'], r['last']), r['nights']), True),
    'newest': ('Latest', lambda r: (r['last'], r['frames']), True),
    'oldest': ('Earliest', lambda r: (r['first'], -r['frames']), False),
}


def _days(a, b):
    try:
        return (datetime.fromisoformat(b) - datetime.fromisoformat(a)).days
    except (TypeError, ValueError):
        return 0


def top_targets(by='frames', where='all', n=10) -> list:
    """The Leader Board: targets ranked by one of TOP_BY (frames, nights, exposure, filters, span, latest,
    earliest), in one place or both."""
    by = by if by in TOP_BY else 'frames'
    groups = defaultdict(list)
    for t in _load_targets().get('targets', []):
        if where in ('all', '', None) or t['where'] == where:
            groups[_key(t['name'])].append(t)
    rows = [_summary(_display(es), es) for es in groups.values()]
    _label, key, reverse = TOP_BY[by]
    rows.sort(key=key, reverse=reverse)
    for r in rows:
        r['span_days'] = _days(r['first'], r['last'])
    return rows[:n]


def detail(name: str) -> dict | None:
    """One target: where it is (paths) and every night with its filters, frames and exposure."""
    entries = [t for t in _load_targets().get('targets', []) if _key(t['name']) == _key(name)]
    if not entries:
        return None
    name = _display(entries)
    nights = defaultdict(list)
    per_filter = defaultdict(lambda: {'frames': 0, 'exp_s': 0.0, 'nights': set()})
    for e in entries:
        for i in e['items']:
            it = dict(zip(ITEM_KEYS, i))
            nights[(it['night'], e['where'])].append(it)
            pf = per_filter[(it['tel'], it['cam'], it['filter'])]
            pf['frames'] += it['frames']
            pf['exp_s'] += it['exp_s']
            pf['nights'].add(it['night'])
    return {
        **_summary(name, entries),
        'places': [{'where': e['where'], 'label': WHERE_LABELS[e['where']], 'path': e['path'], 'folder': e['name'],
                    'frames': sum(i[4] for i in e['items'])} for e in entries],
        'by_filter': [{'tel': k[0], 'cam': k[1], 'filter': k[2], 'frames': v['frames'],
                       'exp_h': round(v['exp_s'] / 3600, 2), 'nights': len(v['nights'])}
                      for k, v in sorted(per_filter.items(),
                                         key=lambda kv: (kv[0][0], kv[0][1],
                                                         FILTER_ORDER.index(kv[0][2]) if kv[0][2] in FILTER_ORDER else 99))],
        'nights_list': [{'night': n, 'where': w, 'label': WHERE_LABELS[w],
                         'rows': [{'tel': i['tel'], 'cam': i['cam'], 'filter': i['filter'], 'frames': i['frames'],
                                   'exp_s': i['exp_s']} for i in sorted(its, key=lambda i: (i['tel'], i['cam'],
                                   FILTER_ORDER.index(i['filter']) if i['filter'] in FILTER_ORDER else 99))]}
                        for (n, w), its in sorted(nights.items(), reverse=True)],
    }


def search_options() -> dict:
    """Telescopes, filters and years that occur, for the search form."""
    tels, filts, years = set(), set(), set()
    for t in _load_targets().get('targets', []):
        for i in t['items']:
            tels.add(i[0]); filts.add(i[2]); years.add(i[3][:4])
    return {'tels': sorted(tels), 'filters': _order(filts, FILTER_ORDER), 'years': sorted(years, reverse=True)}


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


# ── one target's files: list them and stream the chosen ones ──────────────────

_TIME = re.compile(r'_D\d{4}-\d\d-\d\d[T_](\d\d)(\d\d)(\d\d)')
MAX_LIST = 20000


@contextmanager
def _place(where):
    """The calibrated root of a place; the NAS is mounted for the duration (and unmounted if we mounted it)."""
    if where == 'studio':
        root = _studio_root()
        if not root or not root.is_dir():
            raise RuntimeError('The calibrated folder on this server is missing.')
        yield root
        return
    root, unmount = _nas_root()
    try:
        yield root
    finally:
        unmount()


def _target_dirs(name):
    """[(where, folder)] of the target, from the index."""
    return [(e['where'], e['name']) for e in _load_targets().get('targets', []) if _key(e['name']) == _key(name)]


def files(name: str) -> dict | None:
    """Every frame of one target in each place: {'places': [{where, label, ok, error}], 'files': [...]}"""
    dirs = _target_dirs(name)
    if not dirs:
        return None
    out, places = [], []
    for where, folder in dirs:
        info = {'where': where, 'label': WHERE_LABELS[where], 'ok': False, 'error': ''}
        try:
            with _place(where) as root:
                tdir = root / folder
                if not tdir.is_dir():
                    raise RuntimeError(f'{folder} is no longer here (moved since the last count?).')
                for dirpath, _dirs, names in os.walk(tdir):
                    for fn in names:
                        if not _is_fits(fn) or len(out) >= MAX_LIST:
                            continue
                        p = Path(dirpath) / fn
                        meta = parse(fn) or {}
                        t = _TIME.search(fn)
                        try:
                            size = p.stat().st_size
                        except OSError:
                            continue
                        out.append({'where': where, 'rel': str(p.relative_to(tdir)), 'name': fn, 'size': size,
                                    'night': meta.get('night', ''), 'time': ':'.join(t.groups()) if t else '',
                                    'tel': meta.get('tel', ''), 'cam': meta.get('cam', ''),
                                    'filter': meta.get('filter', ''), 'exp_s': meta.get('exp', 0.0)})
            info['ok'] = True
        except Exception as e:
            logger.warning('data files: %s %s: %s', name, where, e)
            info['error'] = str(e)[:300]
        places.append(info)
    out.sort(key=lambda f: (f['night'], f['time'], f['name']), reverse=True)
    return {'name': dirs[0][1], 'places': places,
            'files': out, 'truncated': len(out) >= MAX_LIST}


class _Sink:
    """A write-only file object for zipfile that hands back what was written since the last pop()."""
    def __init__(self):
        self.buf, self.pos = bytearray(), 0

    def write(self, b):
        self.buf += b
        self.pos += len(b)
        return len(b)

    def tell(self):
        return self.pos

    def flush(self):
        pass

    def pop(self):
        b = bytes(self.buf)
        self.buf.clear()
        return b


def resolve_selection(name: str, picks) -> list:
    """[(where, folder, rel)] for picks 'where:rel' that are FITS files inside the target's folder (checked again
    when streaming). Unknown places and paths that leave the folder are dropped."""
    dirs = dict(_target_dirs(name))
    out = []
    for p in picks:
        where, _, rel = str(p).partition(':')
        if where not in dirs or not rel or not _is_fits(rel):
            continue
        parts = Path(rel).parts
        if Path(rel).is_absolute() or '..' in parts:
            continue
        out.append((where, dirs[where], rel))
    return out


def stream_zip(selection):
    """Yield a zip (stored, zip64) of the selection, one place at a time, reading 1 MB at a time."""
    import zipfile
    sink = _Sink()
    z = zipfile.ZipFile(sink, 'w', zipfile.ZIP_STORED, allowZip64=True)
    by_where = defaultdict(list)
    for where, folder, rel in selection:
        by_where[where].append((folder, rel))
    seen = set()
    for where, items in by_where.items():
        with _place(where) as root:
            for folder, rel in items:
                tdir = (root / folder).resolve()
                p = (tdir / rel).resolve()
                if tdir not in p.parents or not p.is_file():
                    continue
                arc = f'{folder}/{rel}'
                if arc in seen:
                    continue
                seen.add(arc)
                zi = zipfile.ZipInfo.from_file(p, arc)
                zi.compress_type = zipfile.ZIP_STORED
                with open(p, 'rb') as src, z.open(zi, 'w', force_zip64=True) as dst:
                    while True:
                        chunk = src.read(1 << 20)
                        if not chunk:
                            break
                        dst.write(chunk)
                        yield sink.pop()
                yield sink.pop()
    z.close()
    yield sink.pop()
