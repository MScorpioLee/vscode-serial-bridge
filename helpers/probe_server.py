"""Run pyOCD's probe server while holding global physical probe ownership."""

import argparse
import logging
import sys
from time import sleep

from probe_lock import ProbeLock


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--uid', required=True)
    parser.add_argument('--driver', choices=('cmsisdap', 'jlink'), required=True)
    parser.add_argument('--port', type=int, required=True)
    args = parser.parse_args(argv)
    if not 1024 <= args.port <= 65535:
        parser.error('port must be between 1024 and 65535')
    with ProbeLock(args.uid, args.driver):
        # The CLI's ConnectHelper accepts partial IDs. Resolve exactly once and
        # validate the complete descriptor before exposing or opening any probe.
        # CMSIS-DAP's SDK lookup needs its original descriptor case preserved.
        from pyocd.probe.aggregator import DebugProbeAggregator
        from pyocd.core.session import Session
        from pyocd.probe.tcp_probe_server import DebugProbeServer
        probe = DebugProbeAggregator.get_probe_with_id(args.driver + ':' + args.uid)
        actual_uid = getattr(probe, 'unique_id', None)
        if not isinstance(actual_uid, str) or (
                actual_uid.lower() != args.uid.lower() if args.driver == 'cmsisdap'
                else actual_uid != args.uid):
            raise ValueError('Exact probe UID was not found or selected identity did not match')
        options = {'no_config': True, 'serve_local_only': True}
        if args.driver == 'jlink':
            options['jlink.power'] = False
        logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s', stream=sys.stderr)
        # A probe-less options session avoids creating any board or target.
        session = Session(probe=None, auto_open=False, options=options)
        probe.session = session
        server = DebugProbeServer(session, probe, args.port, True)
        session.probeserver = server
        server.start()
        try:
            while server.is_running:
                sleep(0.1)
        finally:
            server.stop()
        return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (ValueError, OSError, RuntimeError) as error:
        print('Probe server: ' + str(error), file=sys.stderr, flush=True)
        raise SystemExit(1)
