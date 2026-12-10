#!/usr/bin/env python3
"""
Offline sanity checks for Terraform, for the mistakes `terraform validate` would catch but which cannot be
run without downloading providers. For every directory that contains .tf files:

  - every var.x / local.x / module.x / data.t.n / resource-reference points at something that exists
  - every module call passes only arguments the module declares, and every required one
  - every module.x.output refers to an output that module declares
  - tfvars files only set variables that exist

Not a replacement for `terraform validate` (CI still runs that); it is what can be checked here and now.

    python3 tools/tf-static-check.py infra
"""
import glob, os, re, sys

META = {"source", "count", "for_each", "depends_on", "providers", "version"}

def block_end(s, i):
    d = 0
    for j in range(i, len(s)):
        d += s[j] == "{"; d -= s[j] == "}"
        if s[j] == "}" and d == 0:
            return j
    raise ValueError("unbalanced braces")

def read(d):
    return "\n".join(open(f).read() for f in sorted(glob.glob(os.path.join(d, "*.tf"))))

def strip_comments(t):
    return re.sub(r"(?m)^\s*(#|//).*$", "", t)

def locals_names(t):
    names = set()
    for m in re.finditer(r"\blocals\s*\{", t):
        body = t[m.end():block_end(t, m.end() - 1)]
        depth = 0
        for line in body.split("\n"):
            if depth == 0:
                mm = re.match(r"\s*(\w+)\s*=", line)
                if mm: names.add(mm.group(1))
            depth += line.count("{") + line.count("[") + line.count("(") - line.count("}") - line.count("]") - line.count(")")
    return names

def check_dir(d, errors):
    raw = read(d); t = strip_comments(raw)
    variables = set(re.findall(r'variable\s+"(\w+)"', t))
    outputs = set(re.findall(r'output\s+"(\w+)"', t))
    resources = set(re.findall(r'resource\s+"(\w+)"\s+"(\w+)"', t))
    datas = set(re.findall(r'data\s+"(\w+)"\s+"(\w+)"', t))
    modules = set(re.findall(r'module\s+"(\w+)"', t))
    locs = locals_names(t)
    rtypes = {a for a, _ in resources}

    for v in set(re.findall(r"\bvar\.(\w+)", t)) - variables: errors.append(f"{d}: var.{v} is not declared")
    for l in set(re.findall(r"\blocal\.(\w+)", t)) - locs: errors.append(f"{d}: local.{l} is not defined")
    for m in set(re.findall(r"\bmodule\.(\w+)", t)) - modules: errors.append(f"{d}: module.{m} is not declared")
    for typ, name in set(re.findall(r"(?<![\w-])data\.(\w+)\.(\w+)", t)) - datas: errors.append(f"{d}: data.{typ}.{name} is not declared")
    for typ, name in set(re.findall(r"(?<![\w.\"])((?:aws|random|tls)_\w+)\.(\w+)", t)):
        if typ in rtypes and (typ, name) not in resources: errors.append(f"{d}: {typ}.{name} is not declared")

    for m in re.finditer(r'module\s+"(\w+)"\s*\{', t):
        name = m.group(1); body = t[m.end():block_end(t, m.end() - 1)]
        src = re.search(r'source\s*=\s*"([^"]+)"', body).group(1)
        mod = os.path.normpath(os.path.join(d, src))
        if not os.path.isdir(mod): errors.append(f"{d}: module.{name} source {src} does not exist"); continue
        mt = strip_comments(read(mod))
        decl = {}
        for v in re.finditer(r'variable\s+"(\w+)"\s*\{', mt):
            decl[v.group(1)] = bool(re.search(r"^\s*default\s*=", mt[v.end():block_end(mt, v.end() - 1)], re.M))
        args = set(re.findall(r"^\s{2}(\w+)\s*=", body, re.M)) - META
        for a in args - set(decl): errors.append(f"{d}: module.{name} passes unknown argument {a}")
        for v, has_default in decl.items():
            if not has_default and v not in args: errors.append(f"{d}: module.{name} is missing required argument {v}")
        outs = set(re.findall(r'output\s+"(\w+)"', mt))
        for o in set(re.findall(rf"\bmodule\.{name}(?:\[\w+\])?\.(\w+)", t)):
            if o not in outs: errors.append(f"{d}: module.{name}.{o} is not an output of {mod}")

    for f in glob.glob(os.path.join(d, "*.tfvars")) + glob.glob(os.path.join(d, "*.tfvars.example")):
        for k in re.findall(r"^(\w+)\s*=", strip_comments(open(f).read()), re.M):
            if k not in variables: errors.append(f"{f}: sets {k}, which is not a variable")

def main(root):
    dirs = sorted({os.path.dirname(p) for p in glob.glob(os.path.join(root, "**", "*.tf"), recursive=True)})
    errors = []
    for d in dirs: check_dir(d, errors)
    for e in errors: print("  ✗", e)
    print(f"checked {len(dirs)} Terraform directories: " + ("clean" if not errors else f"{len(errors)} problem(s)"))
    return 1 if errors else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "infra"))
