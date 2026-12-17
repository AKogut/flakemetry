"""The same test has one identity on every run, and no two tests share one."""

from __future__ import annotations

import json
from typing import Any, Dict, List

import pytest

pytest_plugins = ["pytester"]


def identity(execution: Dict[str, Any]) -> str:
    return json.dumps(
        [execution["filePath"], execution["suite"], execution["title"], execution.get("params")],
        sort_keys=True,
    )


def identities(batch: Dict[str, Any]) -> List[str]:
    return sorted(identity(execution) for execution in batch["executions"])


def params(batch: Dict[str, Any]) -> List[Dict[str, str]]:
    return [execution["params"] for execution in batch["executions"]]


def test_a_simple_value_is_recorded_as_its_text(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import pytest

        @pytest.mark.parametrize("value", ["chrome", 3, 1.5, True, None], ids="abcde")
        def test_value(value):
            pass
        """
    )
    run().assert_outcomes(passed=5)

    assert [values["value"] for values in params(batch())] == ["chrome", "3", "1.5", "True", "None"]


def test_objects_and_functions_keep_their_identity_between_runs(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import pytest
        from unittest.mock import MagicMock

        class User:
            pass

        @pytest.mark.parametrize(
            "make", [lambda: 1, User, pytest.param(MagicMock(spec=str), id="mock")]
        )
        def test_made(make):
            pass

        @pytest.mark.parametrize("browser", ["chrome", "firefox"])
        @pytest.mark.parametrize("user", [User(), User()], ids=["admin", "guest"])
        def test_login(user, browser):
            pass
        """
    )
    run().assert_outcomes(passed=7)
    first = batch()
    run().assert_outcomes(passed=7)

    assert identities(first) == identities(batch())
    assert len(set(identities(first))) == 7
    assert [values["make"] for values in params(first)[:3]] == ["<lambda>", "User", "mock"]
    assert params(first)[3] == {"user": "admin-chrome", "browser": "chrome"}


@pytest.mark.parametrize(
    "marks",
    [
        ['"value", [1, "1", 1.0, "1.0", "1"]'],
        ['"value", ["admin", object()], ids=["first", "admin"]'],
        ['"value", [1, 1]', '"other", [2, 2]'],
        ['"other", ["east-1", "1"]', '"value", ["us", "us-east"]'],
        ['"other", [object(), object()], ids=["c", "b-c"]', '"value", [[], []], ids=["a-b", "a"]'],
    ],
    ids=["same-text", "text-of-an-id", "repeated", "same-node-id", "same-id-of-objects"],
)
def test_two_cases_never_share_an_identity(pytester, run, batch, marks: List[str]) -> None:
    decorators = [f"@pytest.mark.parametrize({mark})" for mark in marks]
    arguments = "value, other" if len(marks) == 2 else "value"
    pytester.makepyfile(
        "\n".join(["import pytest", *decorators, f"def test_case({arguments}):", "    pass"])
    )
    passed = run().parseoutcomes()["passed"]

    found = identities(batch())
    assert len(found) == passed
    assert len(set(found)) == passed


def test_a_case_with_a_repeated_value_is_the_same_when_run_alone(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import pytest

        @pytest.mark.parametrize("value", [1, "1"], ids=["number", "text"])
        def test_case(value):
            pass
        """
    )
    run().assert_outcomes(passed=2)
    together = batch()
    run("test_a_case_with_a_repeated_value_is_the_same_when_run_alone.py::test_case[text]")

    assert params(together)[0] == {"value": "1"}
    assert params(batch()) == params(together)[1:]


def test_the_variant_of_the_run_joins_a_parameter_of_the_same_name(
    pytester, run, batch, monkeypatch
) -> None:
    monkeypatch.setenv("FLAKEMETRY_VARIANT", "ios")
    pytester.makepyfile(
        """
        import pytest

        @pytest.mark.parametrize("variant", ["small", "large"])
        def test_case(variant):
            pass
        """
    )
    run().assert_outcomes(passed=2)

    assert params(batch()) == [{"variant": "ios/small"}, {"variant": "ios/large"}]


def test_a_value_with_colons_stays_out_of_the_suite_and_the_title(pytester, run, batch) -> None:
    pytester.makepyfile(
        test_hosts="""
        import pytest

        class TestHosts:
            @pytest.mark.parametrize("host", ["::1"])
            def test_resolves(self, host):
                pass
        """
    )
    run().assert_outcomes(passed=1)

    execution = batch()["executions"][0]
    assert (execution["suite"], execution["title"]) == ("TestHosts", "test_resolves")


def test_the_directory_pytest_starts_in_does_not_matter(pytester, run, batch, monkeypatch) -> None:
    pytester.makeini("[pytest]")
    tests = pytester.mkdir("sub") / "tests"
    tests.mkdir()
    (tests / "test_cart.py").write_text(
        "def test_adds():\n    pass\n\nclass TestCart:\n    def test_pays(self):\n        pass\n"
    )
    run().assert_outcomes(passed=2)
    from_root = identities(batch())

    for directory in (tests.parent, tests):
        monkeypatch.chdir(directory)
        run().assert_outcomes(passed=2)
        assert identities(batch()) == from_root

    assert {execution["filePath"] for execution in batch()["executions"]} == {
        "sub/tests/test_cart.py"
    }


def test_a_test_outside_the_root_is_named_from_the_root(pytester, run, batch) -> None:
    config = pytester.mkdir("config") / "pytest.ini"
    config.write_text("[pytest]\n")
    (pytester.mkdir("tests") / "test_cart.py").write_text("def test_adds():\n    pass\n")

    for argument in ("tests", "tests/test_cart.py"):
        run("-c", config, argument).assert_outcomes(passed=1)
        execution = batch()["executions"][0]
        assert execution["filePath"] == execution["suite"] == "../tests/test_cart.py"


def test_a_value_that_has_no_text_does_not_touch_the_run(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import pytest

        class Unreadable(str):
            def __str__(self):
                raise RuntimeError("no text")

        @pytest.mark.parametrize("value", [Unreadable("a"), Unreadable("b")])
        def test_case(value):
            pass
        """
    )
    result = run()

    result.assert_outcomes(passed=2)
    assert result.ret == 0
    assert params(batch()) == [{"value": "a"}, {"value": "b"}]
