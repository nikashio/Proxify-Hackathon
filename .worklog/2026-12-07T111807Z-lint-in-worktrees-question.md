- **Their words:**
  > but this should wok on worktress no ?

- **What I did:**
  I read `solution/src/walk.mjs` and the lint walk in `solution/src/lint.mjs`. Lint walks down from the project folder, so inside a worktree the worktree itself is where the walk starts. The planned skip applies only to subfolders that are their own git checkout (a `.git` file or folder), never to the folder lint starts from.
  I checked it in a real worktree, `NextJs-FP/.claude/worktrees/agent-a21145eec6e50c078`: `nsit lint` there prints 2 lines, none of them from other worktrees, and `nsit list` shows the shared memories. The flood only happens when lint runs from the main NextJs-FP checkout and goes down into the agent worktrees inside it.
  I changed nothing.

- **Files changed:** none besides this entry.

- **Where it stands:** answered. Waiting on them about whether to fix lint going into nested checkouts.
