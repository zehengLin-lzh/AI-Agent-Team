"""Shared test setup.

The suite must behave the same on every machine, so it never loads the
developer's own model sources from local_providers/ (which would also make
"auto" the starting source). Set before anything imports the registry.
"""
import os

os.environ["AGENT_TEAM_LOCAL_PROVIDERS"] = "off"
