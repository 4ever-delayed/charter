# charter-core

Answers several kinds of question; today one, what the door may sign for one tick. A small [Rattle](https://github.com/anthropics/rattle)
program: a service writes a question on a line, and it writes the answer on a line. The first number of a line is its kind,
and a kind it has no rule for is answered `1 0 no unreadable`, as is any line it cannot read or over 512 bytes.
Services ask it through `src/core/client.ts`, whose `RULES` (`src/core/rules.ts`) lists each kind.

```
$ printf '1 7 5000 5000 50000 50000 0\n1 8 5000 5000 50000 55000 0\n' | core/bin/charter-core
1 7 sign 55000
1 8 no charged
```

The numbers of kind 1 are: kind, id, price, amount asked, charged when this tick first signed, charged now, highest voucher booked
without an answer. The second line is the theft of 2026-12-15. It runs on x86-64 Linux with AVX2 only.

| Path | What it is |
|---|---|
| `src/main.rt` | The program and its contracts: it reads a line, and its kind says which rule answers |
| `src/rules/` | A rule for each kind, and its contracts. `tick.rt` is kind 1 |
| `specs/` | What the contracts mean. **To know what is promised, read these two.** `specs/Tick.antt` is kind 1's rule. |
| `proofs/` | Why it holds. Rattle checks these, so you need not. `Guarantee.antt` has worked examples. |
| `bin/` | The proved program, and what it was built from |
| `build.sh` | Proves it, checks that broken versions are refused, and writes `bin/` |

**What Rattle checked:** whatever it is sent, every byte that this program writes is part of the right answer to a line that
it read, in order; it asks for no more input while it owes an answer; its own code does nothing but read its input and
write its output; and no voucher it allows is over `max(start, unanswered) + price`.

**What that does not say:** that the process makes only those system calls, since Rattle's runtime makes its own to start, to get
memory and to exit; that the door sends true numbers, or obeys; anything about
several attempts at one tick, which the door holds to one price by itself (`src/door/tick-ranges.ts`, tested, not proved); that the program is fast, or answers at all; or that
Rattle, a research preview, has no bugs. See `docs/superpowers/specs/2026-12-21-charter-core-design.md`.

## Changing it

`src/door/tick-voucher.ts` holds the same rule: change both. The program is proved on the Rattle server, in under a minute:

```sh
tar cf - --exclude bin core | ssh root@<server> 'rm -rf /root/charter-core/core && mkdir -p /root/charter-core && tar xf - -C /root/charter-core && /root/charter-core/core/build.sh'
scp 'root@<server>:/root/charter-core/core/bin/*' core/bin/
```

A test fails when `src/`, `specs/` or `proofs/` changed and `bin/` did not. On a Mac, add `COPYFILE_DISABLE=1` before `tar`.

## Licenses

Charter's own code here is under the repository's license. `specs/Calls.antt`, `proofs/Calls.antt` and `proofs/Guarantee.antt` are
adapted from Rattle's `tests/programs/cat` (Copyright 2026 Anthropic PBC, `LICENSE-APACHE`). `bin/charter-core` also contains parts
of Rattle's standard library, under that license and those named in Rattle's `NOTICE` at the commit in `bin/built.json`.
