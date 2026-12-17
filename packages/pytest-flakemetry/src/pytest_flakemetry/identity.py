"""What names a test: the same on every run, from every directory and in every worker."""

from __future__ import annotations

import json
import os
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

SIMPLE_TYPES = (str, int, float, bool, type(None))
REPEATED_VALUES = "duplicate no."


@dataclass(frozen=True)
class TestIdentity:
    file_path: str
    suite: str
    title: str
    params: Optional[Dict[str, str]] = None

    def to_json(self) -> str:
        return json.dumps([self.file_path, self.suite, self.title, self.params])

    @classmethod
    def from_json(cls, text: str) -> TestIdentity:
        return cls(*json.loads(text))


def path_from_root(path: Path, root: Path) -> str:
    try:
        return Path(os.path.relpath(path, root)).as_posix()
    except ValueError:
        return path.as_posix()


def file_of(node: Any) -> str:
    root = node.config.rootpath
    if root in node.path.parents:
        return node.nodeid.partition("::")[0]
    return path_from_root(node.path, root)


def _text_of(value: object, case_id: str) -> str:
    if not issubclass(type(value), SIMPLE_TYPES):
        return case_id
    try:
        return str(value)
    except Exception:  # noqa: BLE001
        return case_id


def params_of(item: Any) -> Optional[Dict[str, str]]:
    callspec = getattr(item, "callspec", None)
    if callspec is None:
        return None
    case_id = item.name[len(item.originalname) + 1 : -1] or item.name
    return {str(name): _text_of(value, case_id) for name, value in callspec.params.items()}


def params_of_cases(items: List[Any]) -> List[Optional[Dict[str, str]]]:
    """Number the cases whose values read the same, such as ``1`` and ``"1"``."""
    seen: Counter[str] = Counter()
    cases = []
    for params in map(params_of, items):
        if params is not None:
            values = json.dumps(params, sort_keys=True)
            seen[values] += 1
            if seen[values] > 1:
                params = {**params, REPEATED_VALUES: str(seen[values])}
        cases.append(params)
    return cases


def identity_of(item: Any, params: Optional[Dict[str, str]]) -> TestIdentity:
    file_path = file_of(item)
    title = item.name if params is None else item.originalname
    return TestIdentity(
        file_path=file_path,
        suite=item.parent.nodeid.partition("::")[2] or file_path,
        title=title or item.nodeid,
        params=params,
    )


def identity_from_node_id(node_id: str) -> TestIdentity:
    file_path, _, name = node_id.partition("::")
    path, bracket, case_id = name.partition("[")
    suite, _, title = path.rpartition("::")
    return TestIdentity(
        file_path=file_path or ".",
        suite=suite or file_path,
        title=f"{title}{bracket}{case_id}" or node_id,
    )
