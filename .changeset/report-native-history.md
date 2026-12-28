---
'@flakemetry/cli': patch
---

`flakemetry report --history` puts JUnit XML and `xcresulttool` JSON into the run they came from when each earlier run has a folder of its own with a reporter file in it. Before, every such file counted as one more run, so the other suites seemed to have missed it, and `xcresulttool` files, which have no date, were left out.
