# Rattle programs on a shared base

What Charter's services need when they are written in [Rattle](https://github.com/anthropics/rattle), a language like Rust
whose compiler checks proofs. `base/` is that code, and each program beside it is built with a copy of it. No service uses
any of this yet. `core/` is a program of its own and shares nothing with it.

| Path | What it is |
|---|---|
| `base/src/` | The shared modules. `json.rt` reads and writes JSON, `http/` reads and writes the heads and bodies of HTTP/1.1, and has a server, `sha256.rt` makes a digest, `door_message.rt` makes the text that the door signs |
| `base/specs/` | What the contracts mean. **To know what is promised, read these**, `Json.antt` for JSON and `Http.antt` for HTTP. `Reading.antt`, and the last part of `Http.antt`, are only what private functions promise one another |
| `base/proofs/` | Why it holds. Rattle checks these, so you need not. `Examples.antt` has worked examples |
| `check/` | `base-check`, which answers questions about `base/` for the tests (`src/rattle-base/check.ts`) |
| `serve/` | `base-serve`, a small service on 127.0.0.1, to test the server of `base/` (`src/rattle-base/server.test.ts`) |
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
- **The body** has to be UTF-8, so a service has to refuse one that is not. `door_message` hashes the bytes as they are. The host in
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

## HTTP heads and bodies

`http/head.rt` reads the head of a request or a response, and writes one. `http/body.rt` says how long a body is, and joins
one that comes in chunks. These two open no socket: they are given bytes. Two readers of one connection who disagree where a
message ends can be made to take a part of one for another, so what others read in more than one way is refused.

**What Rattle checked** (the contracts, with `base/specs/Http.antt`):

- `no_injection`: when `write_response` or `write_request` gives a head, its bytes are exactly these lines, each with CR LF
  after it: the first, one for each header given, in order, `name: value`, then `Content-Length`, and the blank one. And a
  reader that also ends a line at a carriage return or a line feed alone finds the same lines, and no more.
- `one_length`: of the lines after its first, exactly one has the name `Content-Length` or `Transfer-Encoding`, in any case
  and with any spaces or tabs in it or around it, and it is the `Content-Length` of the body's length that was given.
- `length_is_one`: `length_of` gives a number only when there is one `Content-Length`, which is digits alone that write that
  number, no `Transfer-Encoding`, and the number is within the limit. It gives `Chunked` only when there is one
  `Transfer-Encoding`, which is `chunked` in any case and nothing else, and no `Content-Length`. It gives `None` only when
  there is neither. Anything else is refused.
- `within`: a body that `unchunk` gives is within the limit, and took no more bytes than there were. The same holds each time
  that bytes are added to a body as it comes (`Chunks::add`): what was taken so far, with what is still to come of a chunk
  that was let in, is within the limit, and what is left for extensions and trailers never grows past 8,192 bytes.
- `short`: of the bytes that were added, at most 8,201 are left untaken, for the caller to bring again.
- The code does not panic.

**What is only tested** (`src/rattle-base/http-parse.test.ts`): that the head of a request is read rightly, against the
server of `node:http` on loopback with 50,000 random heads and 10,000 damaged ones; that of a response, against its client with
10,000 damaged heads; that chunks are joined rightly, against the server with 10,000 random bodies and 10,000 damaged ones;
that a message ends at the same byte as for Node; what is refused, and by which name. These were not compared with Caddy.
**The contracts do not say that a call ends,** nor that what is well formed is taken.

**Limits.** A head has at most 16,384 bytes, with its blank line, and 1,000 headers. A `Content-Length` has at most 19 digits,
and the size of a chunk 8. All the extensions and trailers of one body have at most 8,192 bytes together, where each trailer
counts with its CR LF. A chunk over the limit is refused when its size is read, before its bytes come.

### Where it differs from node:http

Refused here, though `node:http` takes it:

| In the head of a request, and all but the second and third row in that of a response | Refused as |
|---|---|
| A byte over 0x7e in a value, which Node reads as latin1 | `Syntax` |
| A target that does not start with `/`, such as `http://a.example/` or `*`, or that has a `#` | `Syntax` |
| Two spaces in the first line, or a first line with no version | `Syntax` |
| A blank line before the first | `Syntax` |
| `HTTP/2.0` or `HTTP/0.9` | `Version` |
| A `Transfer-Encoding` that is not `chunked` alone. Node gives the request to its handler, and may fail later | `Syntax` |
| A `Transfer-Encoding` in HTTP/1.0 | `Syntax` |
| A `Content-Length` of more than 19 digits, also when the first are zeros | `TooLong` |

| In the head of a response | Refused as |
|---|---|
| Two lines `Transfer-Encoding: chunked`, which Node's client takes as one. Its server refuses them in a request | `Conflict` |
| A status under 100 or over 599: `600`, `999`, `000`, and `099`, which Node reads as 99 | `Syntax` |
| A phrase after the status with a byte over 0x7e, or with a control character that is not a tab | `Syntax` |

| In a body in chunks | Refused as |
|---|---|
| A size of more than 8 digits, also when the first are zeros | `TooLong` |
| An extension with quotes, with nothing after its `=`, or with nothing between two `;` | `Syntax` |
| A byte over 0x7e in a trailer | `Syntax` |
| More than 8,192 bytes of extensions and trailers | `TooLong` |

Taken here, though `node:http` refuses it: a method that Node does not know, such as `BREW` or `get`, and `CONNECT` with a
path. A method is any token, and the service has to refuse those that it does not have.

A test pins each of these. The comparisons above, with Node 22, found no other. They changed one place in a valid message, so
they do not say that there is none.

### What is left to the caller

`http/server.rt` sees to all of these that concern a request, and leaves unknown methods to its handler.

- To find the end of the head, the first CR LF CR LF, and to stop at 16,384 bytes without one.
- `Host`: none, or more than one, is not refused. Node answers 400 for none in HTTP/1.1.
- No body follows the head of a response to `HEAD`, or one with status 1xx, 204 or 304, whatever `length_of` says.
- A response whose length is not said ends with its connection. A request whose length is not said has no body.
- To read a body that comes in pieces with `Chunks`, which takes each byte once. `unchunk` starts at the first byte.

`write_response` gives nothing for a status under 200 or over 599, or for a 204 or 304 with a body. It writes
`Content-Length: 0` for a 204, which RFC 9110 asks a server not to send.

## The server

`serve` in `http/server.rt` answers HTTP/1.1 on a listener, with a thread for each connection, and gives each request and its
body to a handler. It stands behind Caddy: it has no TLS, and no defence against many clients but the limits below.

**What Rattle checked:** the server is memory safe and does not panic, for any handler that never panics, and a handler that may
panic is refused. The heads and bodies that it reads and writes go through the functions above, and their contracts hold here
too. That is all: **no contract says when it answers, what, or that a limit is kept.**

**What is only tested** (`src/rattle-base/server.test.ts`, with `base-serve`): its answers, against an Express app put together as
the host's is; the limits and the closes below; that a client that leaves, 512 that stall, and random bytes stop nobody else;
the same calls through Caddy 2.10.2, over HTTP/2 and HTTP/1.1, with a length and without.

**What was only tried by hand:** that a thread which Linux refuses closes that one connection; that an `accept` which fails is
tried again after 100 ms; and what becomes of a handler's headers, below. When memory runs out the process ends, and no
contract says that it can't.

| Limit | `Limits::usual()` | When it is met |
|---|---|---|
| `head_ms`: the whole head, from its first byte, or from the start of the connection | 10 s | Closed, with no answer |
| `body_ms`: the whole body, from the end of the head. The same again for the whole answer | 30 s | Closed, with no answer |
| `idle_ms`: from the end of an answer to the next first byte. Caddy waits 2 minutes, so this is more | 125 s | Closed |
| `body`: bytes in a body | 163,840 | 413 `{"error":"bad_request"}`, from the length alone if it is said, and closed |
| `connections` at once | 512 | 503 `{"error":"capacity"}`, and closed. 64 of these at once have a second to read it, and any more are closed at once |
| A head of 16,384 bytes | | 400 `{"error":"bad_request"}`, and closed |

- A head or a length that is refused gets that 400, and so does a request that does not name one `Host`. HTTP/1.0 may name none.
- It closes after a refusal, after HTTP/1.0, and after `Connection: close`. The last answer says `Connection: close`. Then it
  reads on for at most a second and 1 MiB, since a close with bytes unread can destroy the answer. A client that sends more
  after a 413 may not see it.
- `Expect: 100-continue` gets its 100 if the body is wanted and none of it came. Any other `Expect` is passed over, where Node
  answers 417.
- An answer to `HEAD` keeps its length and loses its body. Which paths answer `HEAD` is for the handler.
- A handler's `Connection` header is left out. Any other header or status that `write_response` refuses makes the answer
  500 `{"error":"internal"}`.
- It sends no `Date`. Caddy adds one.
- Chunks are taken as they come, and a wrong one is refused when its line or its data ends. Only a line that has not ended, of
  at most about 8 KB, is looked at again when more comes.
- Nothing bounds the time of the handler. One that blocks holds its place among the connections, so to bound it is for the
  handler.
- Memory: 512 connections that each hold back the end of a body of 163,000 bytes took 263 MB in all when it came in
  chunks of one byte, and 226 MB in one chunk. Whoever sets a limit adds to this what the handler and its answers take.

`base-serve <port> [head_ms body_ms idle_ms connections]` writes its port to its output, and Linux chooses one for 0.
`GET /v1/health` gives `{"ok":true}`, `POST /echo` the JSON it was sent, a body that is not JSON 400 `{"error":"bad_request"}`,
and anything else 404 `{"error":"not_found"}`. Unlike Express it takes a path only as it is written here, reads JSON whatever
its `Content-Type`, and takes a number, a string, `true`, `false` or `null` alone.

## base-check

A question is one byte that names an operation, a length as 4 bytes with the lowest first, and that many bytes. An answer is
one byte, 0 for ok or 1 for refused, a length the same way, and the bytes, which for a refusal are its name. A length over
4 MiB ends the program with status 2, before memory is taken for it.

| Operation | What it does | Refusals |
|---|---|---|
| `j` | Reads JSON and writes it back | `Syntax`, `Depth`, `Utf8`, `Trailing` |
| `s` | The SHA-256 of the bytes, in hex | |
| `m` | The door's message for a JSON array `[origin, method, path, body, ts]`: four strings and a whole number that is not negative | Those of `j`; `shape` for anything but five items of these types; `ts` for another number; `method` for one that is not ASCII |
| `q` | The head of a request as JSON: `method`, `target`, `headers` as pairs, and `length`, which is a number up to 163,840, `"chunked"` or null | `Syntax`, `TooLong`, `Version`, `Conflict` |
| `p` | The same for a response, with `status` in place of `method` and `target` | The same |
| `w` | Writes a head: of a response for `[status, headers, length]`, of a request for `[method, target, headers, length]` | Those of `j`; `shape`; `None` for a head that it does not write |
| `c` | Joins chunks. The limit comes first, as 4 bytes, and in the answer how many bytes the chunks took. The answer is empty if they have not all come | `Syntax`, `TooLong`, `Conflict`; `shape` with no limit |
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
