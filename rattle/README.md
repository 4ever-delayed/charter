# Rattle programs on a shared base

What Charter's services need when they are written in [Rattle](https://github.com/anthropics/rattle), a language like Rust
whose compiler checks proofs. `base/` is that code, and each program beside it is built with a copy of it. No service uses
any of this yet. `core/` is a program of its own and shares nothing with it.

| Path | What it is |
|---|---|
| `base/src/` | The shared modules. `json.rt` reads and writes JSON, `sha256.rt` makes a digest, `door_message.rt` makes the text that the door signs |
| `base/specs/` | What the contracts mean. **To know what is promised, read these**, `Json.antt` for JSON. `Reading.antt` is only what private functions promise one another |
| `base/proofs/` | Why it holds. Rattle checks these, so you need not. `Examples.antt` has worked examples |
| `check/` | `base-check`, which answers questions about `base/` for the tests (`src/rattle-base/check.ts`) |
| `bin/` | The programs, and what they were built from: `built.json` has the fields of `core/bin/built.json`, but `program` has a hash for each program, by its name |
| `build.sh` | Proves each program, checks that broken versions are refused, and writes `bin/` |

## JSON

**What Rattle checked** (the contracts of `read` and `write` in `base/src/json.rt`):

- If a text is exactly what is written of a well-formed value, `read` gives that value back.
- `write` adds exactly what is written of the value, and changes nothing before it. So reading what was written of a
  well-formed value gives the value again.
- Whatever bytes `read` is given, a value that it accepts is well formed: at most 64 arrays and objects one inside another,
  each `Int` from -(2^53 - 1) to 2^53 - 1, each `Raw` a JSON number that `Int` does not cover, each string and key UTF-8.
- What is written of such a value has no control character in it, so it is one line.
- The code does not panic.

**What is only tested** (`src/rattle-base/json.test.ts`, against `JSON.parse` and `JSON.stringify` on the same bytes):

- That what is written is what `JSON.stringify` writes. `specs/Json.antt` says what is written, and that it says the same as
  JavaScript is not proved.
- How a text is read that `write` would not write: with space, or with other escapes, such as `\/` and `\u00e9`.
- That what is not JSON is refused, and by which name.
- Everything `base-check` itself does with its input and output. It has no contract.

**The contracts do not say that a call ends.** Each holds of a call that returns. `read` goes at most 64 deep, but `write`
goes as deep as the value it is given. Nor do they say how much memory a call takes: `read` has no limit on the length of
its text, so its caller has to have one.

### Where it differs from JavaScript

Refused by `read`, though `JSON.parse` takes it:

| Text | Refused as |
|---|---|
| Half of a surrogate pair alone in a `\u` escape: `"\ud800"` | `Utf8` |
| A string with bytes that are not UTF-8, which JavaScript replaces with U+FFFD before `JSON.parse` sees them | `Utf8` |
| More than 64 arrays and objects one inside another | `Depth` |

Accepted, and written in another way than `JSON.stringify(JSON.parse(text))`:

| Text | Here | JavaScript |
|---|---|---|
| A number that is not a whole one from -(2^53 - 1) to 2^53 - 1, or is written in another way: `1.50`, `1e3`, `-0`, `9007199254740993` | Keeps its text | `1.5`, `1000`, `0`, `9007199254740992`, and `null` for `1e400` |
| A key that comes twice: `{"a":1,"b":2,"a":3}` | Every member is kept, in order | The last value, in the first place: `{"a":3,"b":2}` |
| A key that is a whole number under 2^32 - 1: `{"b":1,"2":2}` | Keeps its place | Goes first: `{"2":2,"b":1}` |

A test pins each of these. No other difference is known.

## SHA-256 and the door's message

`sha256` gives the digest of some bytes. `door_message` gives the text that the door signs for each request to a host, as
`doorAuthMessage` in `src/door-auth.ts` does. It checks no signature.

**What Rattle checked:** the code does not panic. Nothing else.

**What is only tested** (`src/rattle-base/message.test.ts`):

- That a digest is right, against the published examples and against `node:crypto` on 20,000 random inputs, of every length
  from 0 to 300 bytes among them. No contract says it.
- That the message is the one of `doorAuthMessage`, on 5,000 random requests. No contract says this either.

### Where the message differs from JavaScript

`door_message` leaves four things to its caller, and may give another text than `doorAuthMessage` when they are not seen to:

- **The origin** has to be in the form that `new URL(x).origin` gives. `doorAuthMessage` puts it in that form itself.
- **The method** has to be ASCII. `door_message` puts only the letters a to z in upper case, where `toUpperCase` also changes
  others: `é` to `É`, `ß` to `SS`, `ı` to `I`. For ASCII the two do the same.
- **The body** has to be UTF-8, so a service refuses one that is not. `door_message` hashes the bytes as they are. The host in
  TypeScript decodes the body first (`rawJson` in `src/door-auth.ts`), so it hashes U+FFFD in place of bad bytes.
- **The time** has to be at most 2^53 - 1. `door_message` writes any `u64` exactly, and a JavaScript number may not hold it.

`base-check` refuses these, though `doorAuthMessage` takes them:

| In `[origin, method, path, body, ts]` | Refused as |
|---|---|
| A method that is not ASCII, also one that `toUpperCase` leaves as it is | `method` |
| A `ts` that is negative, over 2^53 - 1, or not written as a whole number: `-1`, `1.5`, `1e3`, `-0` | `ts` |
| Half of a surrogate pair in a string, which JavaScript hashes as U+FFFD | `Utf8` |

A test pins each of these, that the origin is taken as it is given, and that a body which is not UTF-8 is hashed as it is.
`m` can't bring `door_message` such a body or a larger `ts`, so the body is pinned through `s`, and the time by its refusal.
No other difference is known.

## base-check

A question is one byte that names an operation, a length as 4 bytes with the lowest first, and that many bytes. An answer is
one byte, 0 for ok or 1 for refused, a length the same way, and the bytes, which for a refusal are its name. A length over
4 MiB ends the program with status 2, before memory is taken for it.

| Operation | What it does | Refusals |
|---|---|---|
| `j` | Reads JSON and writes it back | `Syntax`, `Depth`, `Utf8`, `Trailing` |
| `s` | The SHA-256 of the bytes, in hex | |
| `m` | The door's message for a JSON array `[origin, method, path, body, ts]`: four strings and a whole number that is not negative | Those of `j`; `shape` for anything but five items of these types; `ts` for another number; `method` for one that is not ASCII |
| any other | | `op` |

To add one, add a line to `answer` in `check/src/main.rt` and to this table. A test asks it with `ask()`.

## Changing it

The programs run on x86-64 Linux with AVX2 only, and are built on the Rattle server, in a minute or two:

```sh
COPYFILE_DISABLE=1 tar --no-xattrs -cf - --exclude bin rattle | ssh root@<server> 'rm -rf /root/charter-rattle/rattle && mkdir -p /root/charter-rattle && tar xf - -C /root/charter-rattle && /root/charter-rattle/rattle/build.sh'
scp 'root@<server>:/root/charter-rattle/rattle/bin/*' rattle/bin/
```

`src/rattle-base/built.test.ts` fails when anything here but this file changed and `bin/` did not.

The programs also contain parts of Rattle's standard library, under Apache-2.0 (`core/LICENSE-APACHE`) and the licenses named
in Rattle's `NOTICE` at the commit in `bin/built.json`.
