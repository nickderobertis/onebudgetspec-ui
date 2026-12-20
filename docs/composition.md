# How this repository was composed

Built with the create-repo skill (dero-skills v1.63.0). Its composer takes one shape per run,
so the plan was composed three times — `--shape library`, `--shape cli` and `--shape react`,
each with `--language rust --language typescript --releasing` — and the references are their
union. The CI/CD shape is `compose_repo_plan.py --ci-cd . --language rust --name onebudgetspec-ui`.

References composed: base.md, project-graph.md, shapes/library.md, shapes/cli.md,
shapes/web-app.md, shapes/react.md, languages/rust.md, languages/typescript.md,
intersections/rust-cli.md, ci.md, llmlint.md, releasing.md, tools/onebudgetspec.md.
