"""Automatic photometry of each night's Lulin frames, shown on the Daily Trigger page.

Every morning (bot ``auto_phot``, after the reduction pipeline has calibrated the night) and on request:

1. Find last night's calibrated frames:  <Calibrated_Science>/<target>/Calibrated_<target>_D<yyyy-mm-dd>T…_<SLT|LOT>_….fits
   grouped by (target folder, telescope). Targets whose name starts with "EP" are left to the EP pipeline (skipped).
2. For each group, a Pipeline workspace AUTO_<target>_<TEL>_<yyyymmdd> (owner ``auto-photometry``; not in anyone's
   workspace list, admins can open it) gets copies of the frames and runs AutoPhOT with template subtraction (TS)
   against a downloaded survey template (Pan-STARRS where it covers the target, else Legacy, else SDSS), frames
   stacked by the night's plan (plan_stack_size: one point per filter, or one per repeat for a repeat target; nights
   before PLAN_STACKS_FROM used STACK_SIZE; if that gives nothing, the single frames), PSF photometry,
   calibration catalog from the coverage check (Pan-STARRS where it covers the target); a band that catalog does
   not have (u in Pan-STARRS) is calibrated against one that does: SDSS where it covers the target, else Gaia XP.
   Each image's subtraction is checked (ts_ok): AutoPhOT subtracted it, its alignment did not fail, the flux scale
   of the kernel agrees with the stars', and few artifacts were masked. Bands AutoPhOT could not align at all are
   tried once more in AUTO_<…>_relaxTS with its alignment-verification gates off (sparse u frames, a template with
   few stars); those subtractions must pass a stricter flux-scale check. Images that still fail, or a TS run that
   fails outright, are measured again without TS in AUTO_<…>_noTS and those points are used instead.
3. The points (detections, and 3σ limits for non-detections) go into the Kinder object's photometry with the
   telescope ``SLT(AUTO)`` / ``LOT(AUTO)``, or ``SLT(AUTO, w/o TS)`` / ``LOT(AUTO, w/o TS)`` for the points measured
   without TS. A re-run of the same night replaces them.
4. obs.auto_phot keeps the state and the numbers for the page; a 60″ zoom per filter is saved as PNG in the
   workspace (auto_frames/<filter>.png), so the page keeps showing it after the FITS are cleaned up.
"""
import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

logger = logging.getLogger(__name__)

AUTO_USER = 'auto-photometry'
AUTO_NAME = 'Auto photometry'
TZ8 = timezone(timedelta(hours=8))
FRAME_RE = re.compile(r'_D(\d{4}-\d{2}-\d{2})T\d{6}_.*?_(SLT|LOT)[_\-]', re.I)
CATALOG_PREFERENCE = ('pan_starrs', 'sdss', 'skymapper', 'legacy', 'gaia')
BAND_CATALOGS = ('sdss', 'pan_starrs', 'legacy', 'gaia')     # for a band the main catalog lacks (u: SDSS, else Gaia XP)
ALL_SKY = {'gaia'}
WAIT_SLOT_S = 3 * 3600          # wait at most this long for a free AutoPhOT slot
RUN_TIMEOUT_S = 3 * 3600        # one target's run
POLL_S = 15
MAX_DEFAULT_ANSWERS = 5         # AutoPhOT asking (unknown telescope / filter): accept its default this often


# A subtraction is used only if AutoPhOT's own checks pass (columns of LightCurve_Output.csv)
TS_MAX_FSCALE_DISC_PCT = 20.0   # kernel flux scale vs the stars' photometric scale (flux_scale_discrep_pct)
TS_MAX_ARTIFACTS = 10           # dipole / residual regions masked in the difference (subtraction_artifact_regions)
RESCUE_SUFFIX = '_rescueTS'     # frames whose subtraction failed, each stacked with the frames just before and after
NO_TS_SUFFIX = '_noTS'          # the workspace of the fallback run
ALT_SUFFIX = '_altTS'           # the same night subtracted with the other survey's templates
PROBE_SUFFIX = '_probe'          # + 1, 2…: the sample of frames each template setting is tried on first
RELAX_SUFFIX = '_relaxTS'       # bands AutoPhOT could not align, tried again with its verification gates off
# AutoPhOT settings of the _relaxTS run: accept an alignment it cannot fully verify (too few / clustered stars)
RELAX_OVERRIDES = {
    'template_subtraction.alignment_require_verification': False,
    'template_subtraction.alignment_fail_on_poor_coverage': False,
    'template_subtraction.alignment_require_post_swarp_verification': False,
    'template_subtraction.alignment_allow_non_scamp_fallback': True,
}
RELAX_MAX_FSCALE_DISC_PCT = 10.0   # a relaxed alignment's subtraction must agree with the stars this closely
ALIGN_FAIL_NOTE = 'AutoPhOT could not align'
# frames per stack, per band ('*' = any other band): u is faint in one Lulin frame, so two per point; the others one
# per point. Stacks never span two visits (a gap > STACK_VISIT_GAP_MIN between frames of a filter).
STACK_SIZE = {'u': 2, '*': 1}
STACK_VISIT_GAP_MIN = 30
# From this night on the stacks follow the night's plan (plan_stack_size): a target without repeat gives one point per
# filter (all its frames of the night stacked); a repeat target one point per repeat (that filter's planned frames).
# Earlier nights keep STACK_SIZE, so re-running them does not merge points that were measured apart.
PLAN_STACKS_FROM = date(2026, 11, 30)
PLAN_MAX_FRAMES = 200               # per filter per repeat; more is a typo, not a plan
ALT_SURVEY = {'panstarrs': 'legacy', 'legacy': 'panstarrs', 'sdss': 'skymapper', 'skymapper': 'sdss'}
TEMPLATE_MARKER = 'kinder_template.json'   # written by scripts/pipeline/autophot_templates.py per band


def auto_ncpu():
    """AutoPhOT's nCPU for one auto run: its images (one stack per band) are measured this many at a time. The
    server's cores, less a few for the site and people's runs, shared by the auto runs that go at once
    (24 cores, 4 runs: 5, so a night's five bands go together). AUTO_PHOT_NCPU overrides it."""
    from app.services.pipeline import autophot as ap
    env = os.environ.get('AUTO_PHOT_NCPU')
    if env and env.strip().isdigit() and int(env) > 0:
        return int(env)
    return max(1, ((os.cpu_count() or 1) - 4) // max(1, ap.MAX_RUNNING_AUTO))


def label(telescope, ts=False):
    return f'{telescope}(AUTO)' if ts else f'{telescope}(AUTO, w/o TS)'


def ts_check(row):
    """(ok, why) for one image's photometry row (ap.photometry rows): is its template subtraction usable?"""
    if not row.get('ts'):
        return False, 'not subtracted'
    if row.get('align_q') == 'fail':
        return False, 'template alignment failed'
    disc = row.get('fscale_disc')
    if disc is not None and disc > TS_MAX_FSCALE_DISC_PCT:
        return False, f'kernel flux scale off by {disc:.0f}%'
    art = row.get('artifacts')
    if art is not None and art > TS_MAX_ARTIFACTS:
        return False, f'{art:.0f} subtraction artifacts'
    return True, ''


TS_SIZE_ARCMIN = 10.0           # template side: 20′ was tried (2026-12-02) and the kernel fit failed far more often
                                # (AT2026afqt 2026-11-30 single frames: 33/317 TS vs 292/317 at 10′)
# Before a night's TS runs, each template setting is tried on a sample of its frames and the run uses the best one
# (most points passing the TS check, then the smallest kernel flux-scale offset). 2026-12-02: one size does not suit
# every field (AT2026afqt: 292/317 at 10′, 33/317 at 20′).
PROBE_SIZES = (6.0, 10.0, 13.0)  # arcmin; the Legacy Survey cutout tops out at 13′
PROBE_FRAMES = 8                 # per band, spread over the night
PROBE_MIN_FRAMES = 16            # fewer frames than this: no probe, the whole night costs about as much
TS_MIN_BOX = 3.0                # arcmin: a smaller box around the target holds too few stars to align a template
TEMPLATE_LABEL = {'panstarrs': 'Pan-STARRS', 'legacy': 'Legacy Survey', 'sdss': 'SDSS', 'skymapper': 'SkyMapper'}
BOX_RE = re.compile(r'measuring a ([0-9.]+)′ box around the target')


def no_ts_reason(tid, band):
    """Why AutoPhOT did not subtract this band in a workspace, from what the runner left there (the band's template
    marker, the box it measured); None when the workspace says nothing."""
    import json
    from app.services.pipeline import autophot as ap
    try:
        d = ap.tdir(tid, must=False)
        if not (d / 'images' / 'templates').is_dir():      # not a template-subtracted run
            return None
        try:
            mk = json.loads((d / 'images' / 'templates' / f'{band}_template' / TEMPLATE_MARKER).read_text())
        except (OSError, ValueError):
            mk = None
        try:
            m = BOX_RE.findall((d / 'web_run.log').read_text(errors='replace'))
            box = float(m[-1]) if m else None
        except OSError:
            box = None
    except Exception:
        return None
    if not mk:
        return 'no survey template in this band'
    label = TEMPLATE_LABEL.get(mk.get('survey'), mk.get('survey') or 'survey')
    side = mk.get('side')
    if side is not None and side < TS_MIN_BOX:
        return f'the {label} template has only {side:.1f}′ of data around the target'
    if box is not None and box < TS_MIN_BOX:
        return f'too few stars in the {box:g}′ box around the target to align the {label} template'
    return f'AutoPhOT could not align the {label} template'


GAIA_DOWN_RE = re.compile(r'\[web\] Gaia archive not answering \((.*?)\): (.+?) not calibrated in this run')


def zp_notes(tid):
    """{band: why it has no zero point} from what the runner logged in a workspace (bands calibrated against Gaia XP
    in a run when the Gaia archive did not answer)."""
    from app.services.pipeline import autophot as ap
    try:
        text = (ap.tdir(tid, must=False) / 'web_run.log').read_text(errors='replace')
    except Exception:
        return {}
    m = GAIA_DOWN_RE.findall(text)
    if not m:
        return {}
    why, bands = m[-1]
    note = (f'its reference stars come from Gaia XP spectra, and the Gaia archive did not answer during this run '
            f'({why[:80]}); Rerun once it is back')
    return {b: note for b in bands.split()}


def relaxed_note(p, rel_by_image):
    """The w/o TS note of a point AutoPhOT could not align, told by its relaxed-alignment try: that try aligned the
    template but its subtraction failed the check (e.g. AT2026afqt z, 2026-11-25: aligned, kernel flux scale off by
    40% on a shallow frame with 5 stars) — not 'could not align'."""
    q = rel_by_image.get(p.get('image'))
    note = (q or {}).get('ts_note') or ''
    if q and not q.get('ts') and note and not note.startswith(ALIGN_FAIL_NOTE) and note not in ('not subtracted', 'template alignment failed'):
        return 'aligned only with relaxed checks, ' + (note[len('relaxed alignment: '):] if note.startswith('relaxed alignment: ') else note)
    return p.get('ts_note')


def skipped_name(target):
    return str(target).strip().upper().startswith('EP')


def last_night(now=None):
    """The evening whose frames are complete: before noon (UTC+8) the one before yesterday is still being taken
    care of by the morning run, so 'last night' is always the local date minus one."""
    now = now or datetime.now(TZ8)
    return (now - timedelta(days=1)).date()


# ── 1. frames ────────────────────────────────────────────────────────────────

def calibrated_root():
    from app.services.pipeline import calibrated
    return calibrated.root()


def scan(night, root=None):
    """{(target folder, telescope): [frame paths]} for one night."""
    root = Path(root) if root else calibrated_root()
    day = night.isoformat() if isinstance(night, date) else str(night)
    out = {}
    for d in sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith('.')):
        for f in sorted(d.rglob('*.fit*')):
            if not f.is_file() or f.name.startswith('.'):
                continue
            m = FRAME_RE.search(f.name)
            if m and m.group(1) == day:
                out.setdefault((d.name, m.group(2).upper()), []).append(f)
    return out


_frames_cache = {}
FRAMES_TTL = 300


def night_frames(night):
    """{(target, telescope): {'n', 'filters': {band: count}}} for the page, from the calibrated folder (5 min cache);
    {} when the folder is not on this server."""
    key = night.isoformat()
    hit = _frames_cache.get(key)
    if hit and time.time() - hit[0] < FRAMES_TTL:
        return hit[1]
    try:
        groups = scan(night)
    except Exception as e:
        logger.info('auto_phot: cannot list the frames of %s (%s)', key, e)
        groups = {}
    out = {}
    for k, frames in groups.items():
        counts = {}
        for f in frames:
            b = _band(f) or '?'
            counts[b] = counts.get(b, 0) + 1
        out[k] = {'n': len(frames), 'filters': counts}
    _frames_cache.clear() if len(_frames_cache) > 20 else None
    _frames_cache[key] = (time.time(), out)
    return out


# ── 2. position, catalog, workspace ─────────────────────────────────────────

def _object(target):
    """(Kinder object name, ra, dec) or (None, None, None)."""
    from app.db import get_db_connection
    from app.db.transient import TNSObjectDB
    name = TNSObjectDB.resolve_object_name(target) or TNSObjectDB.resolve_object_name(target.replace(' ', ''))
    if not name:
        return None, None, None
    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute('SELECT ra, dec FROM transient.objects WHERE name = %s LIMIT 1', (name,))
        r = cur.fetchone()
    if r and r[0] is not None and r[1] is not None:
        return name, float(r[0]), float(r[1])
    return name, None, None


def _from_targets(target):
    try:
        from app.db.obs import _parse_dec_deg, _parse_ra_deg, get_observation_targets
        for t in get_observation_targets(active_only=False):
            if str(t.get('name') or '').replace(' ', '') == target.replace(' ', '') and t.get('ra') and t.get('dec'):
                return _parse_ra_deg(t['ra']), _parse_dec_deg(t['dec'])
    except Exception:
        logger.exception('auto_phot: observation targets lookup failed')
    return None, None


def _from_header(path):
    from astropy import units as u
    from astropy.coordinates import SkyCoord
    from astropy.io import fits
    h = fits.getheader(path)
    ra, dec = h.get('RA') or h.get('OBJCTRA'), h.get('DEC') or h.get('OBJCTDEC')
    if ra is None or dec is None:
        return None, None
    try:
        return float(ra), float(dec)
    except (TypeError, ValueError):
        c = SkyCoord(str(ra), str(dec), unit=(u.hourangle, u.deg))
        return c.ra.deg, c.dec.deg


def position(target, frames):
    """(obj_name, ra, dec): the Kinder object's position, else the observation target's, else the FITS header's."""
    name, ra, dec = _object(target)
    if ra is None:
        ra, dec = _from_targets(target)
    if ra is None and frames:
        ra, dec = _from_header(frames[0])
    return name, ra, dec


def choose_catalog(ra, dec):
    try:
        from app.services.pipeline import coverage
        cats = coverage.check(ra, dec)['catalogs']
        for c in CATALOG_PREFERENCE:
            if (cats.get(c) or {}).get('ok'):
                return c
    except Exception as e:
        logger.info('auto_phot: coverage check failed (%s); using the footprint rule', e)
    return 'pan_starrs' if dec > -30 else 'skymapper'


_cat_bands = None


def catalog_bands():
    """{catalog: set of bands} from AutoPhOT's databases/catalog.yml (its key panstarrs is our pan_starrs)."""
    global _cat_bands
    if _cat_bands is None:
        import yaml
        path = Path(__file__).resolve().parents[1] / 'vendor' / 'autophot' / 'databases' / 'catalog.yml'
        try:
            raw = yaml.safe_load(path.read_text()) or {}
        except (OSError, yaml.YAMLError) as e:
            logger.warning('auto_phot: cannot read %s (%s)', path, e)
            raw = {}
        out = {}
        for name, cols in raw.items():
            if isinstance(cols, dict):
                out['pan_starrs' if name == 'panstarrs' else name] = {k for k in cols if f'{k}_err' in cols}
        _cat_bands = out
    return _cat_bands


def band_catalogs(ra, dec, main, bands):
    """{band: catalog} for the bands the main catalog has no magnitudes in, e.g. {'u': 'sdss'} next to Pan-STARRS."""
    have = catalog_bands()
    missing = sorted(b for b in bands if b and b not in have.get(main, set()))
    if not missing:
        return {}
    try:
        from app.services.pipeline import coverage
        cats = coverage.check(ra, dec)['catalogs']
    except Exception as e:
        logger.info('auto_phot: coverage check failed (%s); all-sky catalogs only for %s', e, missing)
        cats = {}
    out = {}
    for b in missing:
        for c in BAND_CATALOGS:
            if c != main and b in have.get(c, set()) and (c in ALL_SKY or (cats.get(c) or {}).get('ok')):
                out[b] = c
                break
    return out


def _norm_name(name):
    return re.sub(r'\s+', '', str(name or '')).lower()


def plan_stack_size(night, target, telescope):
    """The stack_size map (scripts/pipeline/autophot_web_run.group_frames) that night's plan asks for: with a repeat,
    {band: the frames planned per repeat in that filter} (each repeat its own point); without one, {'*': 0} (each
    filter's frames of the night stacked into one point). The plan is the trigger logged for that night (obs.logs),
    else the target's own filters and repeat (obs.targets); nothing found → no repeat."""
    rows, chosen = [], {}
    try:
        from app.db import get_db_connection
        from app.db.obs import _ensure_auto_exposure_column
        _ensure_auto_exposure_column()                  # obs.targets.phot_stack exists before it is read
        with get_db_connection() as conn:
            cur = conn.cursor()
            cur.execute('SELECT name, repeat, trigger_filter, trigger_count FROM obs.logs WHERE date = %s AND telescope = %s',
                        (night.isoformat(), telescope))
            rows = [(r[1], list(zip(r[2] or [], r[3] or []))) for r in cur.fetchall() if _norm_name(r[0]) == _norm_name(target)]
            cur.execute('SELECT name, repeat, plan_filter, plan_count, phot_stack FROM obs.targets WHERE telescope = %s',
                        (telescope,))
            for name, rep, pf, pc, ps in cur.fetchall():
                if _norm_name(name) == _norm_name(target):
                    chosen = ps if isinstance(ps, dict) else {}
                    if not rows or not rows[0][1]:
                        rows = [(rep if not rows else rows[0][0], list(zip(pf or [], pc or [])))]
                    break
    except Exception:
        logger.exception('auto_phot: the plan of %s %s %s', night, target, telescope)
    repeat, plan = rows[0] if rows else (0, [])
    sizes = _plan_sizes(night, target, telescope, repeat, plan)
    # the target's own choice (Daily Trigger › target › Exposures › Stack): frames per point in that band, 0 = the night
    for b, n in chosen.items():
        if b == 'rescue':
            continue
        try:
            n = int(n)
        except (TypeError, ValueError):
            continue
        if 0 <= n <= PLAN_MAX_FRAMES:
            sizes[str(b)[:1].lower()] = n
    return sizes


def _plan_sizes(night, target, telescope, repeat, plan):
    if not repeat or int(repeat or 0) <= 0:
        return {'*': 0}
    sizes = {}
    for f, n in plan:
        m = re.match(r'\s*([A-Za-z])', str(f or ''))
        if m:
            k = int(n or 1)
            if not 1 <= k <= PLAN_MAX_FRAMES:      # a count no plan has (AT2026afqt's log: gp ×48763): one per point
                logger.warning('auto_phot: %s %s %s: planned %r frames in %s; one frame per point', night, target, telescope, n, f)
                k = 1
            sizes[m.group(1).lower()] = k
    sizes.setdefault('*', 1)
    return sizes


def rescue(night, target, telescope, ra, dec, catalog, bands, template, frames, phot, tid, progress=None, stop=None,
           ts_size=None):
    """phot with each failed TS point replaced by the TS point of its frames stacked with their neighbours
    (workspace _rescueTS), where that stack passes the check; the others stay failed for the no-TS fallback."""
    from app.db import auto_phot as db
    from app.services.pipeline import autophot as ap
    bad = [p for p in phot if not p.get('ts')]
    groups, owner = rescue_groups(bad, frames, lambda p: point_members(p.get('ws') or tid, p['image']))
    if not groups:
        logger.info('auto_phot: %s %s %s: TS failed in %d points, none with a frame next to it', night, target, telescope, len(bad))
        return phot
    logger.info('auto_phot: %s %s %s: stacking %d failed TS points with their neighbours', night, target, telescope, len(groups))
    rtid = ensure_workspace(night, target, telescope, ra, dec, catalog, stack=True, bands=bands, template=template,
                            groups=groups, suffix=RESCUE_SUFFIX, ts_size=ts_size)
    need = {n for v in groups.values() for n in v}
    ap.add_files(rtid, [str(f) for f in frames if ap._upload_name(Path(f).name) in need], origin='auto')
    db.upsert(night, target, telescope, status='running', workspace=rtid)
    job = _run_and_wait(rtid, progress=progress, stop=stop)
    if job.get('status') != 'done':
        return phot
    chosen = template_choices(rtid)
    fixed = {}
    for q in _points(rtid):
        tag = str(q.get('image') or '').rsplit('_', 1)[-1]
        p = owner.get(tag)
        if p is None or not q.get('ts'):
            continue
        fixed[id(p)] = {**q, 'template': chosen.get(q.get('filter')), 'rescued': len(groups[tag]),
                        'ts_note': f"stacked with the frames around it ({len(groups[tag])} frames)"}
    logger.info('auto_phot: %s %s %s: %d of %d failed TS points rescued by stacking', night, target, telescope,
                len(fixed), len(bad))
    return [fixed.get(id(p), p) for p in phot]


def rescue_wanted(target, telescope):
    """The target's "Stack with the frames around it when TS fails" (obs.targets.phot_stack['rescue']): on unless the
    target turned it off."""
    try:
        from app.db import get_db_connection
        with get_db_connection() as conn:
            cur = conn.cursor()
            cur.execute('SELECT name, phot_stack FROM obs.targets WHERE telescope = %s', (telescope,))
            for name, ps in cur.fetchall():
                if _norm_name(name) == _norm_name(target):
                    return not (isinstance(ps, dict) and ps.get('rescue') is False)
    except Exception:
        logger.exception('auto_phot: rescue setting of %s %s', target, telescope)
    return True


FRAME_TIME_RE = re.compile(r'_D(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})')


def _frame_time(path):
    m = FRAME_TIME_RE.search(Path(path).name)
    return f'{m.group(1)}T{m.group(2)}:{m.group(3)}:{m.group(4)}' if m else ''


def point_members(tid, image):
    """The frame file names a point was measured on: a stack's members (target.json stacks), else the image itself."""
    from app.services.pipeline import autophot as ap
    try:
        stacks = (ap._read_json(ap.tdir(tid) / 'target.json') or {}).get('stacks') or {}
    except Exception:
        stacks = {}
    for name, v in stacks.items():
        if ap._ap_base(name) == image:
            return [Path(m).name for m in v.get('members') or []]
    return [image]


def rescue_groups(bad, frames, members_of, gap_min=STACK_VISIT_GAP_MIN):
    """{tag: [frame names]}, {tag: point}: each failed point's frames with the frame just before and just after in the
    same band (within gap_min of them), tag rNN. A point with no neighbour gets no group."""
    from datetime import datetime as _dt
    from app.services.pipeline import autophot as ap
    by_band = {}
    for f in frames:
        t = _frame_time(f)
        if t:
            by_band.setdefault(_band(f)[:1], []).append((t, ap._upload_name(Path(f).name)))
    for v in by_band.values():
        v.sort()
    groups, owner = {}, {}
    for i, p in enumerate(bad):
        own = set(members_of(p))
        seq = by_band.get(band_letter(p.get('filter')), [])
        names = [n for _, n in seq]
        base = {ap._ap_base(n): n for n in names}
        idx = sorted(names.index(base.get(m, m)) for m in own if base.get(m, m) in names)
        if not idx:
            continue
        add = []
        for j in (idx[0] - 1, idx[-1] + 1):
            if 0 <= j < len(seq):
                ref = seq[idx[0]][0] if j < idx[0] else seq[idx[-1]][0]
                gap = abs((_dt.fromisoformat(seq[j][0]) - _dt.fromisoformat(ref)).total_seconds()) / 60
                if gap <= gap_min:
                    add.append(seq[j][1])
        if not add:
            continue
        tag = f'r{i:02d}'
        groups[tag] = sorted({names[k] for k in idx} | set(add))
        owner[tag] = p
    return groups, owner


def band_letter(f):
    m = re.match(r'\s*([A-Za-z])', str(f or ''))
    return m.group(1).lower() if m else ''


def stack_sizes(night, target, telescope):
    return plan_stack_size(night, target, telescope) if night >= PLAN_STACKS_FROM else dict(STACK_SIZE)


def workspace_name(night, target, telescope, suffix=''):
    from app.services.pipeline import autophot as ap
    return ap.clean_name(f'AUTO_{target}_{telescope}_{night.strftime("%Y%m%d")}{suffix}')


def choose_template(ra, dec):
    """'auto': the runner picks a survey per band (scripts/pipeline/autophot_templates.py: Pan-STARRS, else the Legacy
    Survey where Pan-STARRS has too little data around the target, SDSS, SkyMapper; u from SDSS or SkyMapper). A band
    no survey covers is measured without subtraction and replaced by the no-TS run like any other failed band."""
    return 'auto'


def _suffix(template, force=None, relax=False):
    return RELAX_SUFFIX if relax else ALT_SUFFIX if force else '' if template else NO_TS_SUFFIX


def ensure_workspace(night, target, telescope, ra, dec, catalog, stack=True, bands=None, template=None, force=None,
                     relax=False, groups=None, suffix=None, ts_size=None):
    """The workspace of one run: with template subtraction from `template`, or without (template=None, the _noTS one
    when it is the fallback of a TS run). force {band: survey}: the _altTS run, those bands tried with that survey.
    relax: the _relaxTS run (AutoPhOT's alignment-verification gates off). stack: frames stacked by STACK_SIZE."""
    from app.services.pipeline import autophot as ap
    tid = workspace_name(night, target, telescope, suffix if suffix is not None else _suffix(template, force, relax))
    if not (ap.runs_root() / tid / 'target.json').is_file():
        ap.create_workspace({'name': tid}, user=AUTO_USER, user_name=AUTO_NAME)
    ts = ({'subtraction': True, 'sub_method': 'sfft', 'ts_download': template, 'ts_size': ts_size or TS_SIZE_ARCMIN} if template
          else {'subtraction': False})
    ap.save_target(tid, {'target': target, 'ra': f'{ra:.6f}', 'dec': f'{dec:.6f}', 'catalog': catalog, 'ncpu': auto_ncpu(),
                         'stack': stack, 'stack_with_singles': False, **ts}, user=AUTO_USER)
    cfg = ap._read_json(ap.tdir(tid) / 'target.json')
    cfg['auto'] = {'night': night.isoformat(), 'target': target, 'telescope': telescope}
    cfg['catalog_bands'] = dict(bands or {})      # per band, where the main catalog has none (the runner maps them)
    cfg['ts_force'] = dict(force or {})
    cfg['stack_size'] = stack_sizes(night, target, telescope) if stack else None
    cfg['stack_groups'] = dict(groups or {}) or None
    cfg['stack_visit_gap_min'] = STACK_VISIT_GAP_MIN
    ov = {k: v for k, v in (cfg.get('overrides') or {}).items() if k not in RELAX_OVERRIDES}
    if relax:
        ov.update(RELAX_OVERRIDES)
    cfg['overrides'] = ov
    ap._write_json(ap.tdir(tid) / 'target.json', cfg)
    return tid


def template_choices(tid):
    """{band: survey} the runner picked in a workspace (its kinder_template.json per band folder)."""
    import json
    from app.services.pipeline import autophot as ap
    out = {}
    root = ap.images_dir(tid) / 'templates'
    if root.is_dir():
        for mk in root.glob(f'*_template/{TEMPLATE_MARKER}'):
            try:
                out[mk.parent.name[:-len('_template')]] = json.loads(mk.read_text())['survey']
            except (OSError, ValueError, KeyError):
                pass
    return out


def better_ts(primary, alt, use):
    """Per image, the better of two template-subtracted runs: a point that passed the subtraction check over one that
    did not, then a detection over a limit, then the higher S/N (AutoPhOT folds the kernel's flux-scale error into it,
    so a template that leaves the host behind scores low). `use`: the bands the alt run measured."""
    alt_by = {p['image']: p for p in alt if p.get('filter') in use}
    out = []
    for p in primary:
        q = alt_by.get(p['image'])
        if q is not None:
            key = lambda x: (bool(x.get('ts')), bool(x.get('det')), x.get('snr') or 0)   # noqa: E731
            if key(q) > key(p):
                p = q
        out.append(p)
    return out


def _unaligned(tid, p):
    """Was this point left unsubtracted because AutoPhOT could not align its template (not: no template, too little
    template data, too few stars in the box)?"""
    note = p.get('ts_note') or ''
    if note in ('', 'not subtracted', 'template alignment failed'):
        note = no_ts_reason(tid, p.get('filter')) or note
        p['ts_note'] = note
    return note.startswith(ALIGN_FAIL_NOTE) or note == 'template alignment failed'


def relaxed_check(p):
    """(ok, why) for a point of the _relaxTS run: passed ts_check there (in _points) and its kernel flux scale agrees
    with the stars within RELAX_MAX_FSCALE_DISC_PCT."""
    disc = p.get('fscale_disc')
    if disc is not None and disc > RELAX_MAX_FSCALE_DISC_PCT:
        return False, f'relaxed alignment: kernel flux scale off by {disc:.0f}%'
    return bool(p.get('ts')), p.get('ts_note') or ''


# ── run one workspace ────────────────────────────────────────────────────────

STOP_FILE = '.stop_requested'          # in the workspace: Stop on the Trigger page (any worker can write it)


class Stopped(Exception):
    pass


def _stop_path(night, target, telescope):
    from app.services.pipeline import autophot as ap
    return ap.runs_root() / workspace_name(night, target, telescope) / STOP_FILE


def stop_requested(night, target, telescope):
    try:
        return _stop_path(night, target, telescope).is_file()
    except Exception:
        return False


def clear_stop(night, target, telescope):
    try:
        _stop_path(night, target, telescope).unlink(missing_ok=True)
    except Exception:
        pass


def request_stop(night, target, telescope):
    """Stop one (night, target, telescope): a queued one does not start, a running AutoPhOT process is killed.
    The row ends as failed / "Stopped", so Retry measures it again."""
    from app.db import auto_phot as db
    from app.services.pipeline import autophot as ap
    p = _stop_path(night, target, telescope)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(datetime.now(timezone.utc).isoformat())
    # every run of that night: the TS one and the _altTS / _relaxTS / _rescueTS / _noTS ones that follow it
    # (AT2026afqt 2026-11-30: a Stop killed only the first and the _altTS run went on after a restart)
    for suffix in ('', ALT_SUFFIX, RELAX_SUFFIX, RESCUE_SUFFIX, NO_TS_SUFFIX,
                   *(f'{PROBE_SUFFIX}{i}' for i in range(1, len(PROBE_SIZES) + 2))):
        tid = workspace_name(night, target, telescope, suffix)
        if _still_running(tid):
            try:
                ap.stop(tid)
            except ap.PipelineError:
                pass
    db.upsert(night, target, telescope, status='failed', reason='Stopped', finished_at=datetime.now(timezone.utc))


def _wait_for_slot(stop=None):
    from app.services.pipeline import autophot as ap
    end = time.time() + WAIT_SLOT_S
    while ap._running_count(auto=True) >= ap.MAX_RUNNING_AUTO:     # its own slot: people's runs are not counted
        if time.time() > end or (stop and stop()):
            raise RuntimeError('Another auto photometry run did not finish.')
        time.sleep(30)


def _run_and_wait(tid, progress=None, stop=None):
    """Start AutoPhOT and wait for it; returns the final job state."""
    from app.services.pipeline import autophot as ap
    end = time.time() + WAIT_SLOT_S
    while True:                       # a Retry from the page and the daily run may reach the slot together
        _wait_for_slot(stop)
        if stop and stop():
            raise Stopped()
        try:
            ap.start(tid, AUTO_USER)
            break
        except ap.PipelineError as e:
            if 'Auto photometry is already running' not in str(e) or time.time() > end:   # all slots taken meanwhile
                raise
            time.sleep(30)
    return _wait(tid, progress, stop)


def _still_running(tid):
    """A run of this workspace that outlived the process that started it (Kinder restarted during a deploy)."""
    from app.services.pipeline import autophot as ap
    try:
        return (ap.runs_root() / tid / 'target.json').is_file() and ap.job_status(tid).get('status') == 'running'
    except Exception:
        return False


def _wait(tid, progress=None, stop=None):
    """Wait for the workspace's AutoPhOT run to end (answering its questions with the default); the final job state."""
    from app.services.pipeline import autophot as ap
    t0, answers = time.time(), 0
    while True:
        time.sleep(POLL_S)
        j = ap.job(tid)
        if progress and j.get('progress'):
            progress(j['progress'])
        if j.get('status') != 'running':
            return j
        if j.get('waiting'):
            if answers >= MAX_DEFAULT_ANSWERS:
                ap.stop(tid)
                return {**j, 'status': 'failed', 'reason': 'AutoPhOT kept asking for input: '
                        + (j.get('log') or '').strip().splitlines()[-1][:200]}
            ap.answer(tid, '')
            answers += 1
        if time.time() - t0 > RUN_TIMEOUT_S or (stop and stop()):
            ap.stop(tid)
            return {**j, 'status': 'failed', 'reason': 'Stopped: the run took too long' if not (stop and stop()) else 'Stopped'}


def _fail_reason(tid, job):
    from app.services.pipeline import autophot as ap
    if job.get('reason'):
        return job['reason']
    try:
        st = ap.image_status(tid) or {}
        for f in st.get('failed') or []:
            if f.get('hint') or f.get('errors'):
                return (f.get('hint') or f['errors'][-1])[:300]
        probs = ap.run_problems(tid)
        if probs:
            return probs[0]['text'][:300]
    except Exception:
        logger.exception('auto_phot: reading why %s failed', tid)
    return 'AutoPhOT measured no image'


def _points(tid):
    """obs.auto_phot.phot from the run's photometry table."""
    from app.services.pipeline import autophot as ap
    ph = ap.photometry(tid) or {}
    li3 = next((i for i, (_, s) in enumerate(ph.get('limits') or []) if abs(s - 3) < 1e-6), 0)
    out = []
    for r in ph.get('rows') or []:
        lim = r['limits'][li3] if r['limits'] else None
        ok, why = ts_check(r)
        if not ok and why == 'not subtracted':
            why = no_ts_reason(tid, r['filter']) or why
        out.append({'filter': r['filter'], 'mjd': r['mjd'], 'mag': r['psf'] if r['det'] else None,
                    'err': r['psf_err'] if r['det'] else None, 'lim': lim, 'snr': r['snr'], 'det': bool(r['det']),
                    'veto': r.get('veto') or '', 'image': r['name'], 'ts': ok, 'ts_note': why,
                    'fscale_disc': r.get('fscale_disc'), 'ws': tid, 'zp': r.get('zp')})
    return flag_bad(out)


MAX_ERR = 1.0          # mag: a larger PSF error is a failed fit, not a measurement (AT2026afqt 2026-11-30: ±6×10⁶)
ZP_MAX_OFF = 0.3       # mag: a frame's zero point this far from the night's median in its filter is not trusted
ZP_MIN_FRAMES = 5      # frames of a filter needed for that median


def flag_bad(points):
    """Points whose fit or zero point failed: no magnitude, no limit, the reason as veto, bad=True (not imported).
    AT2026afqt 2026-11-30 12:39: ZP 21.03 against 21.85 for the frames around it, 0.9 mag too bright."""
    import statistics
    zps = {}
    for p in points:
        if p.get('zp') is not None:
            zps.setdefault(p['filter'], []).append(p['zp'])
    med = {f: statistics.median(v) for f, v in zps.items() if len(v) >= ZP_MIN_FRAMES}
    for p in points:
        why = None
        if p.get('err') is not None and p['err'] > MAX_ERR:
            why = f"PSF fit failed (error ±{p['err']:.3g} mag)"
        elif p.get('zp') is not None and p['filter'] in med and abs(p['zp'] - med[p['filter']]) > ZP_MAX_OFF:
            why = f"zero point {p['zp']:.2f}, {p['zp'] - med[p['filter']]:+.2f} from the night's {med[p['filter']]:.2f}"
        if why:
            p.update(det=False, mag=None, err=None, lim=None, veto=why, bad=True)
    return points


def merge_fallback(phot, fallback):
    """The TS points with each image whose subtraction failed its check replaced by the no-TS point of that image
    (when the no-TS run measured it); a failed TS point with no replacement is kept and stays marked ts=False."""
    by_image = {p['image']: p for p in fallback}
    out = []
    for p in phot:
        if p.get('ts') or p['image'] not in by_image:
            out.append(p)
        else:
            out.append({**by_image[p['image']], 'ts': False, 'ts_note': p.get('ts_note') or 'not subtracted',
                        'ts_ws': p.get('ws')})
    return out


def _safe(band):
    return re.sub(r"[^A-Za-z0-9]", "_", band)


def _frame_pngs(tid, ra, dec, phot):
    """auto_frames/<filter>.png, a 60″ zoom of the best image of each filter (the Last night thumbnails), and
    <filter>_field.png, that image's whole field north up on one grid for all filters (field.json), the Workspace's."""
    import json
    from astropy.coordinates import SkyCoord
    from app.services.pipeline import autophot as ap
    from app.services.pipeline import previews
    d = ap.tdir(tid) / 'auto_frames'
    d.mkdir(exist_ok=True)
    coord = SkyCoord(ra, dec, unit='deg')
    best = {}
    for p in phot:
        cur = best.get(p['filter'])
        if cur is None or (p.get('snr') or 0) > (cur.get('snr') or 0):
            best[p['filter']] = p
    made, grid = [], None
    gfile = d / 'field.json'
    if gfile.is_file():
        try:
            grid = json.loads(gfile.read_text())
        except ValueError:
            grid = None
    for f, p in best.items():
        try:
            _, original, _ = previews._sources(tid, p['image'], None)
        except Exception:
            logger.exception('auto_phot: frame of %s %s', tid, f)
            original = None
        if not original:
            continue
        try:
            png = previews.zoom_png(original, coord)
            if png:
                (d / f'{_safe(f)}.png').write_bytes(png)
                made.append(f)
            if grid is None:
                grid = previews.field_grid(original)
                if grid:
                    gfile.write_text(json.dumps(grid))
            fpng = previews.field_png(original, coord, grid) if grid else None
            if fpng:
                (d / f'{_safe(f)}_field.png').write_bytes(fpng)
        except Exception:
            logger.exception('auto_phot: frame pngs %s %s', tid, f)
    return made


def ensure_field_pngs(row):
    """Rows measured before the whole-field images existed: draw them now while the FITS are still kept (once)."""
    from app.services.pipeline import autophot as ap
    tid = row.get('workspace')
    if not tid or row.get('status') != 'done' or row.get('ra') is None:
        return
    try:
        d = ap.tdir(tid, must=False) / 'auto_frames'
    except ap.PipelineError:
        return
    mark = d / '.field_tried'
    if (d / 'field.json').is_file() or mark.exists() or not d.is_dir():
        return
    mark.touch()
    _frame_pngs(tid, row['ra'], row['dec'], row.get('phot') or [])


def field_grid(tid):
    import json
    from app.services.pipeline import autophot as ap
    try:
        return json.loads((ap.tdir(tid, must=False) / 'auto_frames' / 'field.json').read_text())
    except (OSError, ValueError, ap.PipelineError):
        return None


# A survey image of the frames' field: the first of these with data at the target. 'ls' layers come from the
# Legacy Survey viewer (any size, north up), 'hips' from CDS hips2fits.
FIELD_SURVEYS = [('euclid', 'Euclid Q1', 'hips', 'CDS/P/Euclid/Q1/color'),
                 ('dr11', 'Legacy DR11', 'ls', 'ls-dr11'), ('dr10', 'Legacy DR10', 'ls', 'ls-dr10'),
                 ('ps1', 'Pan-STARRS1', 'ls', 'ps1'), ('hsc', 'HSC PDR3', 'ls', 'hsc-dr3'), ('sdss', 'SDSS', 'ls', 'sdss'),
                 ('dss', 'DSS2', 'hips', 'CDS/P/DSS2/color')]
LS_CUTOUT = 'https://www.legacysurvey.org/viewer/jpeg-cutout'
_locks, _locks_guard = {}, threading.Lock()


def _lock(key):
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())
HIPS2FITS = 'https://alasky.cds.unistra.fr/hips-image-services/hips2fits'


def _survey_fetch(kind, layer, grid):
    import requests
    if kind == 'ls':
        r = requests.get(LS_CUTOUT, params={'ra': f"{grid['ra']:.6f}", 'dec': f"{grid['dec']:.6f}", 'layer': layer,
                                            'width': grid['nx'], 'height': grid['ny'], 'pixscale': f"{grid['scale']:.4f}"},
                         timeout=40)
    else:
        r = requests.get(HIPS2FITS, params={'hips': layer, 'ra': f"{grid['ra']:.6f}", 'dec': f"{grid['dec']:.6f}",
                                            'width': grid['nx'], 'height': grid['ny'], 'projection': 'TAN',
                                            'fov': max(grid['w'], grid['h']) / 3600, 'format': 'jpg'}, timeout=30)
    if r.status_code != 200 or not r.headers.get('content-type', '').startswith('image/'):
        return None
    return r.content


def _has_sky_at(jpg, xy, box=6):
    """False when the image is flat around the target (outside the survey: the services answer with black)."""
    import io
    from PIL import Image
    try:
        with Image.open(io.BytesIO(jpg)) as im:
            x, y = int(round(xy[0])), int(round(xy[1]))
            cut = im.convert('L').crop((max(0, x - box), max(0, y - box), x + box + 1, y + box + 1))
            lo, hi = cut.getextrema()
            return hi - lo > 4 or hi > 12
    except Exception:
        return False


def _ring(jpg, xy, grid):
    """The survey image with the target ringed like on the frames."""
    import io
    from PIL import Image, ImageDraw
    try:
        with Image.open(io.BytesIO(jpg)) as im:
            im = im.convert('RGB')
            r = max(6, round(max(grid['nx'], grid['ny']) * 0.025))
            ImageDraw.Draw(im).ellipse([xy[0] - r, xy[1] - r, xy[0] + r, xy[1] + r], outline=(0, 229, 255), width=2)
            buf = io.BytesIO()
            im.save(buf, format='JPEG', quality=90)
            return buf.getvalue()
    except Exception:
        return jpg


def field_survey(row):
    """{'key', 'label'} of the survey image of this row's field (auto_frames/survey.jpg), fetched the first time;
    {'key': None} when no survey has the target (or the frames have no field yet)."""
    import json
    from astropy.coordinates import SkyCoord
    from app.services.pipeline import autophot as ap
    from app.services.pipeline import previews
    tid = row.get('workspace')
    grid = field_grid(tid) if tid else None
    if not grid or row.get('ra') is None:
        return {'key': None}
    d = ap.tdir(tid, must=False) / 'auto_frames'
    meta = d / 'survey.json'
    with _lock(str(meta)):
        if meta.is_file():
            try:
                return json.loads(meta.read_text())
            except ValueError:
                pass
        xy = previews.target_px(grid, SkyCoord(row['ra'], row['dec'], unit='deg'))
        out, unsure = {'key': None}, False
        for key, label_, kind, layer in FIELD_SURVEYS:
            try:
                jpg = _survey_fetch(kind, layer, grid)
            except Exception as e:
                logger.info('auto_phot: %s survey %s: %s', tid, key, e)
                jpg, unsure = None, True
            if jpg and xy and _has_sky_at(jpg, xy):
                (d / 'survey.jpg').write_bytes(_ring(jpg, xy, grid))
                out = {'key': key, 'label': label_}
                break
            if jpg is None:
                unsure = True
        if out['key'] or not unsure:            # a service that did not answer may have it next time
            meta.write_text(json.dumps(out))
        return out


def survey_path(tid):
    from app.services.pipeline import autophot as ap
    try:
        p = ap.tdir(tid, must=False) / 'auto_frames' / 'survey.jpg'
    except ap.PipelineError:
        return None
    return p if p.is_file() else None


def details(row):
    """Why a row failed / what its run is doing, for the Trigger page: {'reason', 'images': [{'name', 'status',
    'hint', 'errors'}], 'problems': [...], 'log': last lines of the AutoPhOT log, 'progress'}."""
    from app.services.pipeline import autophot as ap
    out = {'reason': row.get('reason') or '', 'images': [], 'problems': [], 'log': '', 'progress': None}
    tid = row.get('workspace')
    if not tid or not (ap.runs_root() / tid / 'target.json').is_file():
        return out
    try:
        j = ap.job(tid)
        out['log'] = '\n'.join((j.get('log') or '').splitlines()[-80:])
        out['progress'] = j.get('progress')
        out['job'] = {k: j.get(k) for k in ('status', 'start', 'end', 'code')}
    except Exception:
        logger.exception('auto_phot: job of %s', tid)
    try:
        st = ap.image_status(tid) or {}
        out['images'] = [{k: f.get(k) for k in ('name', 'status', 'hint', 'errors', 'filter')} for f in st.get('failed') or []][:30]
        out['n_in'], out['n_ok'] = st.get('n_in'), st.get('n_ok')
        out['problems'] = ap.run_problems(tid)
    except Exception:
        logger.exception('auto_phot: image status of %s', tid)
    out['zp_notes'] = zp_notes(tid)
    return out


def frame_png_path(tid, band, field=False):
    from app.services.pipeline import autophot as ap
    try:
        p = ap.tdir(tid, must=False) / 'auto_frames' / f'{_safe(band)}{"_field" if field else ""}.png'
    except ap.PipelineError:
        return None
    return p if p.is_file() else None


POINT_FIELDS = ('date', 'mjd', 'filter', 'psf', 'psf_err', 'ap', 'ap_err', 'snr', 'det', 'veto', 'zp', 'zp_err', 'zp_ok',
                'zp_flags', 'zp_n', 'fwhm', 'airmass', 'exptime', 'ts', 'align_q', 'fscale_disc', 'artifacts')
POINT_KINDS = ('sci', 'tmpl', 'diff')


def point_workspaces(row, p):
    """The workspaces that may hold this point's image, the one its subtraction was tried in first: the failed TS
    run of a point measured without TS (ts_ws), the run it came from (ws), then every run of that night."""
    night = row['night'] if isinstance(row['night'], date) else date.fromisoformat(str(row['night']))
    names = [p.get('ts_ws'), p.get('ws')]
    order = (RELAX_SUFFIX, '', ALT_SUFFIX, NO_TS_SUFFIX) if p.get('relaxed') else ('', ALT_SUFFIX, RELAX_SUFFIX, NO_TS_SUFFIX)
    names += [workspace_name(night, row['target'], row['telescope'], s) for s in order]
    seen, out = set(), []
    for n in names:
        if n and n not in seen:
            seen.add(n)
            out.append(n)
    return out


def _find_point(row, image):
    for p in row.get('phot') or []:
        if p.get('image') == image:
            return p
    return None


def _point_sources(row, p):
    """(workspace, {'sci', 'tmpl', 'diff': FITS path or None}) of the first workspace that has this image's folder."""
    from app.services.pipeline import autophot as ap
    from app.services.pipeline import previews
    for tid in point_workspaces(row, p):
        try:
            if not (ap.runs_root() / tid / 'target.json').is_file():
                continue
            folder, original, diff = previews._sources(tid, p['image'], None)
        except Exception:
            continue
        if folder is None and original is None:
            continue
        tmpl = None
        if folder is not None:      # the template AutoPhOT aligned onto this frame, written next to it
            tmpl = next((f for f in sorted(folder.glob('*template*.fit*')) if f.is_file()
                         and not f.name.startswith(('diff_', 'cleaned_', 'zogy_'))), None)
        return tid, {'sci': original, 'tmpl': tmpl, 'diff': diff}
    return None, {}


def point_detail(row, image):
    """One point of a row for its dialog and the API: the stored point, the run it was measured in, AutoPhOT's
    numbers for that image (zp, fwhm, airmass, alignment, flux scale, artifacts) and which cutouts exist."""
    from app.services.pipeline import autophot as ap
    p = _find_point(row, image)
    if p is None:
        return None
    tid, src = _point_sources(row, p)
    out = {'point': p, 'workspace': tid, 'images': [k for k in POINT_KINDS if src.get(k)], 'autophot': None}
    for ws in [w for w in (p.get('ws'), tid) if w]:
        try:
            ph = ap.photometry(ws) or {}
        except Exception:
            continue
        r = next((r for r in ph.get('rows') or [] if r.get('name') == image), None)
        if r:
            out['autophot'] = {k: r.get(k) for k in POINT_FIELDS}
            out['autophot']['workspace'] = ws
            break
    return out


def point_png(row, image, kind, arcsec=60):
    """A 60″ zoom of this point's frame ('sci'), its aligned template ('tmpl') or the difference ('diff'), drawn
    once into auto_frames/points/ of the run it came from; the path, or None."""
    from astropy.coordinates import SkyCoord
    from app.services.pipeline import autophot as ap
    from app.services.pipeline import previews
    if kind not in POINT_KINDS or row.get('ra') is None:
        return None
    p = _find_point(row, image)
    if p is None:
        return None
    tid, src = _point_sources(row, p)
    if not tid or not src.get(kind):
        return None
    d = ap.tdir(tid) / 'auto_frames' / 'points'
    out = d / f'{_safe(Path(image).name)}_{kind}.png'
    if out.is_file():
        return out
    with _lock(f'point:{tid}:{image}:{kind}'):
        if out.is_file():
            return out
        png = previews.zoom_png(src[kind], SkyCoord(row['ra'], row['dec'], unit='deg'), arcsec=arcsec)
        if not png:
            return None
        d.mkdir(parents=True, exist_ok=True)
        out.write_bytes(png)
    return out


def api_row(row):
    """A row for the key API: everything a reader needs to see why TS worked or not, no server paths."""
    keys = ('id', 'night', 'target', 'telescope', 'obj_name', 'status', 'reason', 'n_frames', 'n_done', 'filters',
            'ra', 'dec', 'workspace', 'started_at', 'finished_at')
    out = {k: row.get(k) for k in keys}
    for k in ('night', 'started_at', 'finished_at'):
        if out.get(k) is not None and not isinstance(out[k], str):
            out[k] = out[k].isoformat()
    out['points'] = [{k: p.get(k) for k in ('image', 'filter', 'mjd', 'mag', 'err', 'lim', 'snr', 'det', 'veto', 'ts',
                                             'ts_note', 'fscale_disc', 'template', 'relaxed', 'ws', 'ts_ws')}
                     for p in row.get('phot') or []]
    out['probe'] = row.get('probe')
    out['limits'] = {'ts_max_fscale_disc_pct': TS_MAX_FSCALE_DISC_PCT, 'ts_max_artifacts': TS_MAX_ARTIFACTS,
                     'relaxed_max_fscale_disc_pct': RELAX_MAX_FSCALE_DISC_PCT}
    return out


def import_points(phot, telescope):
    """obs points for the Kinder object: detections with their error, non-detections as their 3σ limit
    (what ap.export_rows gives for PSF at 3σ), each labelled TS or w/o TS."""
    pts = []
    for p in phot:
        if p.get('mjd') is None or p.get('bad'):
            continue
        if p.get('det') and p.get('mag') is not None:
            mag, err = round(p['mag'], 3), (round(p['err'], 3) if p.get('err') is not None else None)
        elif p.get('lim') is not None:
            mag, err = round(p['lim'], 3), None
        else:
            continue
        pts.append({'mjd': round(p['mjd'], 5), 'magnitude': mag, 'magnitude_error': err,
                    'filter': re.sub(r'\s+', '_', p.get('filter') or '') or 'unknown',
                    'telescope': label(telescope, bool(p.get('ts')))})
    return pts


def _import(phot, obj_name, telescope, old_ids):
    """Replace this night's AUTO points of the object: delete the previous run's rows, insert the new ones."""
    from app.db.transient import TNSObjectDB
    if old_ids:
        TNSObjectDB.delete_photometry_points(obj_name, old_ids)
    pts = import_points(phot, telescope)
    return TNSObjectDB.add_photometry_batch_ids(obj_name, pts) if pts else []


def probe_sample(frames, n=PROBE_FRAMES):
    """Up to n frames per band, spread evenly over the night (file names carry the UT time)."""
    by = {}
    for f in sorted(frames, key=lambda f: Path(f).name):
        by.setdefault(_band(f), []).append(f)
    out = []
    for fs in by.values():
        k = min(n, len(fs))
        out += [fs[round(i * (len(fs) - 1) / max(k - 1, 1))] for i in range(k)] if k > 1 else fs[:1]
    return list(dict.fromkeys(out))


def probe_score(points):
    """(points that passed the TS check, minus the median kernel flux-scale offset): higher is better."""
    import statistics
    off = [p['fscale_disc'] for p in points if p.get('fscale_disc') is not None]
    return (sum(bool(p.get('ts')) for p in points), -(statistics.median(off) if off else 1e9))


def probe_settings(first):
    """The template settings a night is tried with: each size from PROBE_SIZES with the best survey per band, and
    10′ with the other survey (ALT_SURVEY) first where `first` ({band: survey} of a probe run) names one."""
    out = [{'size': s, 'force': {}} for s in PROBE_SIZES]
    force = {b: ALT_SURVEY[v] for b, v in (first or {}).items() if v in ALT_SURVEY}
    if force:
        out.append({'size': TS_SIZE_ARCMIN, 'force': force})
    return out


def run_target(night, target, telescope, frames, stop=None, stack_only=False):
    """Measure one (night, target, telescope); returns its obs.auto_phot row."""
    from app.db import auto_phot as db
    from app.services.pipeline import autophot as ap
    filters = sorted({_band(f) for f in frames} - {''})
    base = dict(n_frames=len(frames), filters=filters)
    if skipped_name(target):
        return db.upsert(night, target, telescope, status='skipped', reason='EP targets are left to the EP pipeline', **base)
    prev = next((r for r in db.for_night(night) if r['target'] == target and r['telescope'] == telescope), None)
    obj_name, ra, dec = position(target, frames)
    if ra is None:
        return db.upsert(night, target, telescope, status='failed', obj_name=obj_name,
                         reason='No position: not a Kinder object, not an observation target, no RA/Dec in the header', **base)
    if stop_requested(night, target, telescope):           # stopped while it waited in the queue
        return db.upsert(night, target, telescope, status='failed', reason='Stopped', finished_at=datetime.now(timezone.utc))
    now = datetime.now(timezone.utc)
    row = db.upsert(night, target, telescope, status='queued', obj_name=obj_name, ra=ra, dec=dec, reason=None,
                    n_done=0, started_at=now, finished_at=None, probe=None, **base)
    try:
        catalog = choose_catalog(ra, dec)
        bands = band_catalogs(ra, dec, catalog, filters)
        if bands:
            logger.info('auto_phot: %s %s: %s, and %s', target, telescope, catalog,
                        ', '.join(f'{b} from {c}' for b, c in bands.items()))
        phot = []
        progress = lambda p: db.upsert(night, target, telescope, n_done=p['done'])   # noqa: E731
        outer = stop
        stop = lambda: bool(outer and outer()) or stop_requested(night, target, telescope)   # noqa: E731
        # frames are stacked by the night's plan (stack_sizes: one point per filter, or per repeat for a repeat
        # target; STACK_SIZE before PLAN_STACKS_FROM); the page's Rerun / Retry / Measure now measure those groups only, and the daily run falls
        # back to the single frames when the groups give nothing
        template = choose_template(ra, dec)
        if not template:
            logger.info('auto_phot: %s %s: no template survey covers it; measuring without TS', target, telescope)

        best = {'size': TS_SIZE_ARCMIN, 'force': {}}

        def measure(stack, tpl, force=None, relax=False, suffix=None, use=None, size=None):
            suffix = suffix if suffix is not None else _suffix(tpl, force, relax)
            tid = workspace_name(night, target, telescope, suffix)
            if _still_running(tid):             # started before a restart: wait for it instead of starting another
                logger.info('auto_phot: %s is still running from before; waiting for it', tid)
                db.upsert(night, target, telescope, status='running', workspace=tid)
                job = _wait(tid, progress, stop)
            else:
                tid = ensure_workspace(night, target, telescope, ra, dec, catalog, stack=stack, bands=bands, template=tpl,
                                       force=force, relax=relax, suffix=suffix, ts_size=size or best['size'])
                ap.add_files(tid, [str(f) for f in (use or frames)], origin='auto')
                db.upsert(night, target, telescope, status='running', workspace=tid)
                job = _run_and_wait(tid, progress=progress, stop=stop)
            return tid, job, (_points(tid) if job.get('status') == 'done' else [])

        # try each template setting on a sample of the night first and run with the best one
        if template and len(frames) >= PROBE_MIN_FRAMES:
            sample = probe_sample(frames)
            tried, first = [], None
            i = 0
            while i < len(settings := probe_settings(first)):
                if stop():
                    raise Stopped()
                st = settings[i]
                i += 1
                ptid, pjob, pts = measure(False, template, force=st['force'] or None, suffix=f'{PROBE_SUFFIX}{i}',
                                          use=sample, size=st['size'])
                if first is None and pts:
                    first = template_choices(ptid)
                tried.append((probe_score(pts), i, st))
                logger.info('auto_phot: %s %s %s: probe %s′%s: %d/%d TS, median flux-scale offset %s', night, target,
                            telescope, f"{st['size']:g}", ' ' + ', '.join(f'{b} {v}' for b, v in st['force'].items())
                            if st['force'] else '', probe_score(pts)[0], len(pts),
                            f'{-probe_score(pts)[1]:.0f}%' if pts and probe_score(pts)[1] > -1e9 else '–')
            if tried:
                best = max(tried, key=lambda t: (t[0], t[2]['size'] == TS_SIZE_ARCMIN and not t[2]['force'], -t[1]))[2]
                logger.info('auto_phot: %s %s %s: using %s′%s', night, target, telescope, f"{best['size']:g}",
                            ' with ' + ', '.join(f'{b} {v}' for b, v in best['force'].items()) if best['force'] else '')
                db.upsert(night, target, telescope, probe=[{'size': st['size'], 'force': st['force'], 'ts': sc[0],
                                                            'fscale': None if sc[1] <= -1e9 else -sc[1]}
                                                           for sc, _, st in tried] + [{'chosen': best}])
        for stack in ((True,) if stack_only else (True, False)):
            if stop():
                raise Stopped()
            tid, job, phot = measure(stack, template, force=best['force'] or None, suffix='')
            # the other survey's templates where there is one (Pan-STARRS ↔ Legacy Survey, SDSS ↔ SkyMapper): keep
            # each band's better subtraction (SN2026gzf: Legacy left its host's core behind; AT2026afqt: Pan-STARRS
            # had 5′ of data and failed in r and z)
            first = template_choices(tid) if template == 'auto' and phot else {}
            force = {b: ALT_SURVEY[s] for b, s in first.items() if s in ALT_SURVEY}
            if force:
                if stop():
                    raise Stopped()
                _, _, alt = measure(stack, template, force=force)
                altws = workspace_name(night, target, telescope, ALT_SUFFIX)
                other = template_choices(altws)
                # every band the alt run measured: with the other survey, or with the same one (u from SkyMapper
                # alone) as a second try — AutoPhOT's alignment is not deterministic on sparse frames (AT2026aifu u,
                # 2026-11-17: no alignment in the first run, TS and S/N 12.5 in the second)
                use = {b for b in force if other.get(b)}
                for p in phot:
                    p['template'] = first.get(p.get('filter'))
                for p in alt:
                    p['template'] = other.get(p.get('filter'))
                if use:
                    phot = better_ts(phot, alt, use)
                    logger.info('auto_phot: %s %s %s: templates %s', night, target, telescope,
                                ', '.join(f"{p['filter']} {p.get('template')}" for p in phot))
            # bands AutoPhOT could not align at all: once more with its verification gates off (stricter check after)
            unaligned = sorted({p['filter'] for p in phot if not p.get('ts') and _unaligned(tid, p)})
            if template and unaligned:
                if stop():
                    raise Stopped()
                logger.info('auto_phot: %s %s %s: %s not aligned; trying again with relaxed alignment checks',
                            night, target, telescope, ' '.join(unaligned))
                _, _, rel = measure(stack, template, relax=True)
                relws = workspace_name(night, target, telescope, RELAX_SUFFIX)
                chosen = template_choices(relws)
                for p in rel:
                    p['template'] = chosen.get(p.get('filter'))
                    p['relaxed'] = True
                    ok, why = relaxed_check(p)
                    if p.get('ts') and not ok:
                        p['ts'], p['ts_note'] = False, why
                phot = better_ts(phot, rel, set(unaligned))
                rel_by = {q['image']: q for q in rel}
                for p in phot:
                    if not p.get('ts') and p.get('filter') in unaligned:
                        p['ts_note'] = relaxed_note(p, rel_by)
            # frames whose subtraction failed, each stacked with the frames just before and after (the target's option)
            if template and phot and any(not p.get('ts') for p in phot) and rescue_wanted(target, telescope):
                if stop():
                    raise Stopped()
                phot = rescue(night, target, telescope, ra, dec, catalog, bands, template, frames, phot, tid,
                              progress, stop, ts_size=best['size'])
            # a subtraction that failed its check (or a TS run that gave nothing): measure without TS and use that
            bad = [p for p in phot if not p.get('ts')]
            if template and (bad or not phot):
                if stop():
                    raise Stopped()
                logger.info('auto_phot: %s %s %s: %s; measuring without TS', night, target, telescope,
                            'the TS run gave no photometry' if not phot else
                            '; '.join(sorted({f"{p['filter']} {p.get('ts_note')}" for p in bad})))
                tid2, job2, phot2 = measure(stack, None)
                if phot:
                    phot = merge_fallback(phot, phot2)
                else:
                    for p in phot2:
                        p['ts_note'] = no_ts_reason(tid, p.get('filter')) or 'the template-subtracted run measured nothing'
                    tid, job, phot = tid2, job2, phot2
            if phot or job.get('reason'):
                break
            if stack:
                logger.info('auto_phot: %s %s %s: the stacks gave no photometry; measuring the single frames', night, target, telescope)
        if not phot:
            return db.upsert(night, target, telescope, status='failed', reason=_fail_reason(tid, job),
                             finished_at=datetime.now(timezone.utc))
        db.upsert(night, target, telescope, workspace=tid)        # the page opens the run the points came from
        ids = []
        if obj_name:
            ids = _import(phot, obj_name, telescope, (prev or {}).get('phot_ids') or [])
        _frame_pngs(tid, ra, dec, phot)
        return db.upsert(night, target, telescope, status='done', phot=phot, phot_ids=ids, n_done=len(frames),
                         reason=None if obj_name else 'Not a Kinder object: measured, not added to a Transient page',
                         finished_at=datetime.now(timezone.utc))
    except Stopped:
        logger.info('auto_phot: %s %s %s stopped', night, target, telescope)
        return db.upsert(night, target, telescope, status='failed', reason='Stopped', finished_at=datetime.now(timezone.utc))
    except Exception as e:
        logger.exception('auto_phot: %s %s %s', night, target, telescope)
        if stop_requested(night, target, telescope):
            return db.upsert(night, target, telescope, status='failed', reason='Stopped', finished_at=datetime.now(timezone.utc))
        return db.upsert(night, target, telescope, status='failed', reason=f'{type(e).__name__}: {e}'[:300],
                         finished_at=datetime.now(timezone.utc))


def _band(path):
    m = re.search(r'_T\d{6}_([A-Za-z]+?)p?_', Path(path).name)
    return (m.group(1) if m else '').lower()


def run_night(night, only=None, force=False, stop=None, root=None, stack_only=False):
    """Measure every (target, telescope) of a night that is not done yet; only=(target, telescope) for one.
    Returns a one-line summary."""
    from app.db import auto_phot as db
    groups = scan(night, root)
    have = {(r['target'], r['telescope']): r for r in db.for_night(night)}
    todo = []
    for key, frames in sorted(groups.items()):
        if only and key != tuple(only):
            continue
        r = have.get(key)
        if r and not force and (r['status'] == 'done' or r['status'] == 'skipped') and r['n_frames'] == len(frames):
            continue
        todo.append((key, frames))
    for (target, telescope), frames in todo:                 # the page lists the whole night at once
        if not (only or skipped_name(target)):
            clear_stop(night, target, telescope)                # a new run: an old Stop does not count
            db.upsert(night, target, telescope, status='queued', reason=None, n_done=0, n_frames=len(frames),
                      filters=sorted({_band(f) for f in frames} - {''}))
    # several targets at once (ap.MAX_RUNNING_AUTO, AUTO_PHOT_PARALLEL): each has its own workspace and AutoPhOT process
    from app.services.pipeline import autophot as ap

    def one(item):
        (target, telescope), frames = item
        if stop and stop():
            return None
        try:
            return run_target(night, target, telescope, frames, stop=stop, **({'stack_only': True} if stack_only else {}))
        except Exception:
            logger.exception('auto_phot: %s %s %s', night, target, telescope)
            return {'status': 'failed'}

    done = failed = skipped = 0
    with ThreadPoolExecutor(max_workers=max(1, min(ap.MAX_RUNNING_AUTO, len(todo) or 1)), thread_name_prefix='auto-phot') as pool:
        for row in pool.map(one, todo):
            if not row:
                continue
            done += row['status'] == 'done'
            failed += row['status'] == 'failed'
            skipped += row['status'] == 'skipped'
    return (f'{night}: {len(groups)} target(s) with frames, {done} measured, {failed} failed, {skipped} skipped (EP), '
            f'{len(groups) - len(todo)} already done')


def for_frames(target, keys):
    """What auto photometry did with these frames, for the Pipeline's calibrated picker: keys are (night iso,
    telescope) of the ticked frames of folder ``target``. [{'night', 'telescope', 'status', 'n_frames', 'n_done',
    'mags': [[filter, mag or None, lim]], 'url'}]; nights it never touched and will not (older than the daily
    run's 3 nights) are left out."""
    from app.db import auto_phot as db
    keys = sorted({(str(n), str(t).upper()) for n, t in keys if n and t})
    if not keys:
        return []
    out, oldest = [], last_night() - timedelta(days=2)
    rows = {}
    for n in {k[0] for k in keys}:
        try:
            for r in db.for_night(date.fromisoformat(n)):
                rows[(r['night'], r['telescope'], r['target'])] = r
        except Exception:
            logger.exception('auto_phot: status for %s', n)
    for n, tel in keys:
        r = rows.get((n, tel, target))
        url = '/daily_trigger#dtAuto'
        if r:
            mags = [[p['filter'], p['mag'], p['lim']] for p in r['phot']]
            out.append({'night': n, 'telescope': tel, 'status': r['status'], 'n_frames': r['n_frames'], 'n_done': r['n_done'],
                        'reason': r.get('reason') or '', 'mags': mags, 'url': url})
        elif skipped_name(target):
            continue
        elif date.fromisoformat(n) >= oldest:
            out.append({'night': n, 'telescope': tel, 'status': 'waiting', 'n_frames': 0, 'n_done': 0, 'reason': '',
                        'mags': [], 'url': url})
    return out


def queue_retry(night, target, telescope):
    """Mark one row queued and measure it in a background thread (the Trigger page's Rerun / Retry / Measure now):
    the stacked frames only, no fall-back to the single frames."""
    _frames_cache.pop(night.isoformat(), None)
    import threading
    from app.db import auto_phot as db
    clear_stop(night, target, telescope)
    db.upsert(night, target, telescope, status='queued', reason=None)

    def go():
        try:
            run_night(night, only=(target, telescope), force=True, stack_only=True)
        except Exception:
            logger.exception('auto_phot: retry %s %s %s', night, target, telescope)
    threading.Thread(target=go, daemon=True, name=f'auto-phot-{target}').start()
