---
'@flakemetry/cli': patch
---

`flakemetry junit` uploads pytest reports with a collection error and PHPUnit reports, which nest their suites. A report that cannot be stored is one line on stderr instead of a stack trace. The command then exits `0`, or `1` with `--fail-on-error`. `allure` and `xcresult` do the same.

`flakemetry import` sends the good reports when one of them is bad and names each bad one in one line. A missing directory or a broken manifest is one line too.
