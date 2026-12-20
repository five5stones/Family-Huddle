"""Invoke the installed exporter without putting credentials in command arguments."""
import json
import os
import runpy
import sys
from importlib.metadata import PackageNotFoundError, version

try:
    version("timetree-exporter")
except PackageNotFoundError:
    sys.exit(20)

account = json.load(sys.stdin)
os.environ["TIMETREE_EMAIL"] = account["email"]
os.environ["TIMETREE_PASSWORD"] = account["password"]
sys.argv = ["timetree_exporter", "--calendar_code", account["calendar"], "--output", sys.argv[1]]
runpy.run_module("timetree_exporter", run_name="__main__")
