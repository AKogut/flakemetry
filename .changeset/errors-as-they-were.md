---
'@flakemetry/html-reporter': patch
---

The report shows the error each test really had. Tests are still in one group when their errors differ only in a number or a quoted value, such as `expected 'free' to be 'pro'` and `expected 'usd' to be 'eur'`, but the group says so and each test shows its own error. The history does the same. The search finds every error the list shows.

A Jest failure keeps its lines, so a diff can be read as a diff and is not shown twice.

A test that was only skipped before says so, a report without tests no longer asks to clear a filter, and a report with more than 100,000 tests opens in Chrome.
