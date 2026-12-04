import sys

if sys.version_info < (3, 9):
    print('{"error": "Needs Python 3.9 or later"}', flush=True)
    sys.exit(1)

from murmur_engine.engine import main

sys.exit(main())
