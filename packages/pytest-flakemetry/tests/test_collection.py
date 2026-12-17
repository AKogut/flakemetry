"""A file that does not load is a failed test of that file."""

from __future__ import annotations

import pytest

pytest_plugins = ["pytester"]

in_one_process_and_in_two = pytest.mark.parametrize("workers", ["0", "2"])


@in_one_process_and_in_two
def test_a_file_that_does_not_load_arrives_as_a_failed_run(pytester, run, server, workers) -> None:
    pytester.makepyfile(test_broken="import missing_module")
    result = run("-n", workers, *server.arguments)

    assert result.ret != 0
    assert server.statuses == [202]
    assert server.batches[0]["run"]["status"] == "failed"
    [execution] = server.executions
    assert execution["filePath"] == "test_broken.py"
    assert execution["suite"] == "test_broken.py"
    assert execution["title"] == "(failed to load)"
    assert execution["status"] == "fail"
    assert execution["error"]["message"] == (
        "ModuleNotFoundError: No module named 'missing_module'"
    )
    assert "test_broken.py:1" in execution["error"]["stack"]


@in_one_process_and_in_two
def test_the_other_files_are_recorded_next_to_it(pytester, run, batch, workers) -> None:
    pytester.makepyfile(test_broken="def test_x(: pass", test_fine="def test_ok(): pass")
    run("-n", workers, "--continue-on-collection-errors")

    assert batch()["run"]["status"] == "failed"
    assert sorted(
        (execution["filePath"], execution["title"], execution["status"])
        for execution in batch()["executions"]
    ) == [
        ("test_broken.py", "(failed to load)", "fail"),
        ("test_fine.py", "test_ok", "pass"),
    ]


@in_one_process_and_in_two
def test_two_broken_files_are_two_executions(pytester, run, batch, workers) -> None:
    pytester.makepyfile(test_one="import missing_module", test_two="import missing_module")
    run("-n", workers)

    assert sorted(
        (execution["filePath"], execution["suite"], execution["title"])
        for execution in batch()["executions"]
    ) == [
        ("test_one.py", "test_one.py", "(failed to load)"),
        ("test_two.py", "test_two.py", "(failed to load)"),
    ]


@in_one_process_and_in_two
def test_two_broken_classes_of_a_file_are_one_execution(pytester, run, batch, workers) -> None:
    pytester.makepyfile(
        test_classes="""
        import pytest

        class TestOne:
            @pytest.mark.parametrize("missing", [1])
            def test_x(self):
                pass

        class TestTwo:
            @pytest.mark.parametrize("missing", [1])
            def test_x(self):
                pass
        """
    )
    run("-n", workers)

    [execution] = batch()["executions"]
    assert (execution["filePath"], execution["title"]) == ("test_classes.py", "(failed to load)")
    assert "uses no argument 'missing'" in execution["error"]["message"]


@in_one_process_and_in_two
def test_a_conftest_below_the_root_is_the_file_that_did_not_load(
    pytester, run, batch, workers
) -> None:
    pytester.makeini("[pytest]")
    package = pytester.mkdir("sub")
    (package / "conftest.py").write_text("import missing_module\n")
    (package / "test_sub.py").write_text("def test_sub():\n    pass\n")
    run("-n", workers)

    assert batch()["run"]["status"] == "failed"
    [execution] = batch()["executions"]
    assert (execution["filePath"], execution["title"]) == ("sub/conftest.py", "(failed to load)")
    assert "missing_module" in execution["error"]["message"]


def test_pytest_does_not_start_with_a_broken_conftest_in_the_root(pytester, run, server) -> None:
    pytester.makeconftest("import missing_module")
    pytester.makepyfile("def test_ok(): pass")
    result = run(*server.arguments)

    assert result.ret == pytest.ExitCode.USAGE_ERROR
    assert server.statuses == []


def test_a_skipped_file_is_not_a_failure(pytester, run, batch) -> None:
    pytester.makepyfile(
        test_skipped="import pytest\npytest.skip('not here', allow_module_level=True)",
        test_fine="def test_ok(): pass",
    )
    run()

    assert batch()["run"]["status"] == "passed"
    assert [execution["title"] for execution in batch()["executions"]] == ["test_ok"]


@pytest.mark.parametrize("option", ["--collect-only", "--fixtures"])
def test_listing_the_tests_is_not_a_run(pytester, run, server, option: str) -> None:
    pytester.makepyfile("import missing_module")
    run(option, *server.arguments)

    assert server.statuses == []
