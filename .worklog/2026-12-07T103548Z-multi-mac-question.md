**Their words:**
how does this plugin hanlde runing claude code in multiple enviroment local enviroment like in my case multiple macs

**What I did:**
I read the README storage table and the store/check code (`newId`, status writes, git branch checks) to answer how the plugin behaves across several Macs. No helper agents. I explained that sync is git: shared memories in `.claude/memory/` travel by push/pull, while local memories, strikes, history and session scratch stay on each Mac. I listed the gaps (fetch-dependent branch retirement, per-machine guard strikes, slug collisions, status flips showing up as diffs).

**Files changed:**
none (this log entry only)

**Where it stands:**
Done, question answered. Waiting on them if they want any of the gaps fixed.
