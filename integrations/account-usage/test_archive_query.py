"""Execute the Mac helper's actual archive query against a synthetic database."""
import re
import sqlite3
import unittest
from pathlib import Path


class ArchiveQueryTests(unittest.TestCase):
    def test_all_rows_from_same_revision_are_seen(self):
        source = Path(__file__).with_name("OutputRate.swift").read_text()
        query = re.search(r'let query = """(.*?)"""', source, re.S)[1]
        with sqlite3.connect(":memory:") as db:
            db.execute("CREATE TABLE sessions (session_key TEXT PRIMARY KEY, revision INTEGER, entry_json TEXT)")
            db.executemany("INSERT INTO sessions VALUES (?, ?, '{}')", [(f"codex:{i}", 1) for i in range(300)])
            result = db.execute(query, (0,)).fetchall()
            self.assertEqual(len(result), 300)
            self.assertEqual(len({row[0] for row in result}), 300)


if __name__ == "__main__":
    unittest.main()
