"""Cyclomatic complexity change of the Python functions a diff touches. Called by scripts/evals/metrics.ts.

stdin: {"files": [{"before": str | null, "after": str | null, "removed": [int], "added": [int]}]}
  removed: changed line numbers in the old file, added: changed line numbers in the new file.
stdout: {"delta": int | null}, null when a file does not parse.

A function is touched when its line range holds a removed line (old file) or an added line (new file). Its
complexity is 1 plus one per if, elif, conditional expression, for, while, except handler, match case,
comprehension loop and comprehension if, and one per extra operand of and/or. Nested functions and classes are
measured on their own. The delta is the sum over touched functions after the change minus before; a function that
exists on one side only counts 0 on the other.
"""

import ast
import json
import sys

# ast.match_case exists from Python 3.10 on.
BRANCHES = tuple(
    node for node in (ast.If, ast.IfExp, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler, getattr(ast, "match_case", None)) if node
)
SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)


def complexity(node):
    total = 1
    stack = list(ast.iter_child_nodes(node))
    while stack:
        child = stack.pop()
        if isinstance(child, SCOPES):
            continue
        if isinstance(child, BRANCHES):
            total += 1
        elif isinstance(child, ast.comprehension):
            total += 1 + len(child.ifs)
        elif isinstance(child, ast.BoolOp):
            total += len(child.values) - 1
        stack.extend(ast.iter_child_nodes(child))
    return total


def functions(source):
    """{qualified name: (first line, last line, complexity)} of every function in the source."""
    found = {}

    def visit(node, prefix):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, SCOPES):
                name = prefix + child.name
                if not isinstance(child, ast.ClassDef):
                    found[name] = (child.lineno, child.end_lineno, complexity(child))
                visit(child, name + ".")
            else:
                visit(child, prefix)

    visit(ast.parse(source), "")
    return found


def touched(funcs, lines):
    return {name for name, (first, last, _) in funcs.items() if any(first <= line <= last for line in lines)}


def delta(entry):
    before = functions(entry["before"]) if entry["before"] is not None else {}
    after = functions(entry["after"]) if entry["after"] is not None else {}
    names = touched(before, entry["removed"]) | touched(after, entry["added"])
    return sum(after[n][2] for n in names if n in after) - sum(before[n][2] for n in names if n in before)


def main():
    files = json.load(sys.stdin)["files"]
    try:
        result = sum(delta(entry) for entry in files)
    except SyntaxError:
        result = None
    json.dump({"delta": result}, sys.stdout)


if __name__ == "__main__":
    main()
