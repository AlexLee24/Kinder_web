"""Admin › Pipelines: what the two pipelines are doing on this server — AutoPhOT runs (people's and Auto photometry,
each with its own slots), Reduction batches, the auto photometry queue — and how busy the machine is."""
import os
import time

from app.services.pipeline import autophot as ap
from app.services.pipeline import reduce


def _host():
    import psutil
    vm = psutil.virtual_memory()
    du = psutil.disk_usage(str(ap.runs_root())) if ap.runs_root().is_dir() else None
    return {'cpus': os.cpu_count() or 1, 'cpu_pct': psutil.cpu_percent(interval=0.2),
            'load': [round(x, 2) for x in os.getloadavg()],
            'mem_used': vm.total - vm.available, 'mem_total': vm.total,
            'disk_free': du.free if du else None, 'disk_total': du.total if du else None}


def _cpu_mem(pid):
    """CPU % and memory of a run's process tree (AutoPhOT forks workers)."""
    import psutil
    try:
        p = psutil.Process(pid)
        procs = [p] + p.children(recursive=True)
        cpu = sum(x.cpu_percent(interval=None) for x in procs)
        time.sleep(0.1)
        cpu = sum(x.cpu_percent(interval=None) for x in procs)
        return round(cpu), sum(x.memory_info().rss for x in procs), len(procs)
    except (psutil.Error, OSError):
        return None, None, 0


def autophot_runs():
    r = ap.runs_root()
    out = []
    if not r.is_dir():
        return out
    for d in sorted(r.iterdir()):
        if not (d.is_dir() and not d.name.startswith('.') and ap.TID_RE.fullmatch(d.name)):
            continue
        j = ap._read_json(d / 'job.json')
        if j.get('status') != 'running' or not ap._alive(j.get('pid')):
            continue
        cfg = ap._read_json(d / 'target.json')
        cpu, mem, nproc = _cpu_mem(j['pid'])
        out.append({'workspace': d.name, 'auto': bool(cfg.get('auto')), 'by': j.get('by') or cfg.get('owner') or '',
                    'start': j.get('start'), 'ncpu': cfg.get('ncpu'), 'progress': ap._progress(d / 'web_run.log'),
                    'cpu_pct': cpu, 'mem': mem, 'procs': nproc})
    return out


def reduction_runs():
    r = reduce.root()
    out = []
    if not r.is_dir():
        return out
    for d in sorted(r.iterdir()):
        if not (d.is_dir() and reduce.BID_RE.fullmatch(d.name)):
            continue
        j = reduce.job_status(d.name)
        if j.get('status') != 'running':
            continue
        s = reduce.summary(d.name)
        cpu, mem, nproc = _cpu_mem(j['pid']) if j.get('pid') else (None, None, 0)
        out.append({'id': d.name, 'name': s['name'], 'by': j.get('by') or s.get('owner') or '', 'start': j.get('start'),
                    'step': s.get('step'), 'frames': s.get('n_files'), 'cpu_pct': cpu, 'mem': mem, 'procs': nproc})
    return out


def auto_queue():
    """Auto photometry rows waiting or running (the daily run and Retry / Rerun)."""
    try:
        from app.db import auto_phot as db
        rows = db.active()
        return [{'id': r['id'], 'night': r['night'], 'target': r['target'], 'telescope': r['telescope'],
                 'status': r['status'], 'workspace': r.get('workspace'), 'n_done': r.get('n_done'),
                 'n_frames': r.get('n_frames')} for r in rows]
    except Exception as e:
        return {'error': f'{type(e).__name__}: {e}'[:200]}


def view():
    runs = autophot_runs()
    people = [r for r in runs if not r['auto']]
    auto = [r for r in runs if r['auto']]
    return {'time': time.time(), 'host': _host(),
            'autophot': {'people': {'used': len(people), 'max': ap.MAX_RUNNING},
                         'auto': {'used': len(auto), 'max': ap.MAX_RUNNING_AUTO}, 'runs': runs},
            'reduction': {'runs': reduction_runs(), 'max': None},
            'queue': auto_queue()}
