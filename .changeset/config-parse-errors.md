---
'@flakemetry/cli': patch
---

A `flakemetry.yml` that is not valid YAML is now a diagnosis instead of a crash. A tab in the indentation, an unclosed quote or a duplicate key used to print a `YAMLParseError` stack trace and exit 7. The CLI now names the file and the line and column of each problem, with no stack, and exits 1, the same as for a file that does not validate. An unclosed quote is pointed at where it opens rather than at the end of the file, and a file that cannot be read at all is named too. `flakemetry doctor` reports a file that does not parse or validate as a failed `config` check and still runs the other checks. `flakemetry run` still names the problem, runs the command and exits with its code.
