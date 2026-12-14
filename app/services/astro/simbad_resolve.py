"""Resolve an object name with SIMBAD: main identifier, ICRS position in degrees and object type.

Uses SIMBAD's sim-script (it normalises "M77", "M 77", "NGC1068" the way the web form does) on the CDS server
first and the Harvard mirror second: CDS answered with an outage page on 2026-12-15 while the mirror worked."""
import logging

import requests

logger = logging.getLogger(__name__)

SERVERS = ('https://simbad.cds.unistra.fr', 'https://simbad.cfa.harvard.edu')
_SCRIPT = ('output console=off script=off\n'
           'format object "%IDLIST(1)|%COO(d;A|D)|%OTYPE(V)"\n'
           'query id {name}\n')


class SimbadError(Exception):
    """SIMBAD answered but could not resolve the name (the message is SIMBAD's own, cleaned)."""


def resolve(name, timeout=15):
    """{'main_id', 'ra', 'dec', 'otype', 'server'} for `name`. Raises SimbadError when SIMBAD does not know
    it, RuntimeError when no server answers."""
    name = ' '.join(str(name or '').split())
    if not name or len(name) > 100 or '\n' in name:
        raise SimbadError('Give an object name.')
    last = None
    for server in SERVERS:
        try:
            r = requests.get(server + '/simbad/sim-script', params={'script': _SCRIPT.format(name=name)},
                             timeout=timeout)
        except requests.RequestException as e:
            last = f'{server}: {e}'
            continue
        text = r.text or ''
        if r.status_code != 200 or text.lstrip().lower().startswith('<!doctype') or '<html' in text[:500].lower():
            last = f'{server}: HTTP {r.status_code}'
            continue
        if '::error::' in text:
            msg = [ln.strip() for ln in text.splitlines() if ln.strip().startswith('[')]
            raise SimbadError(msg[0].split(']', 1)[-1].strip() if msg else 'SIMBAD could not resolve this name.')
        for line in text.splitlines():
            parts = line.split('|')
            if len(parts) == 4:
                try:
                    ra, dec = float(parts[1]), float(parts[2])
                except ValueError:
                    continue
                return {'main_id': ' '.join(parts[0].split()), 'ra': ra, 'dec': dec,
                        'otype': parts[3].strip(), 'server': server.split('//')[1]}
        last = f'{server}: unreadable answer'
    logger.warning('SIMBAD resolve failed for %r: %s', name, last)
    raise RuntimeError('SIMBAD is not answering right now.')
