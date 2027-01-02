# temper-blood

A Blood-native implementation of Temper: a governed state machine for each kind of record, checked before it is deployed and kept in SQL. It is all Blood `v0.0.23`: the checker is `vendor/verify`, and the drivers are `vendor/bsqlite` for SQLite and `vendor/pg` for Postgres.

What Temper deploys is an **automaton**: record types, their moves, the policy that says who may make them, and the secrets, egresses, ingresses, timers and modules they use, in one file of Blood (`.blood`). An automaton has a schema of its own in Postgres, or a file of its own in SQLite, with a typed table for each record type.

## Packages

- `pkg/ir` — Immutable Temper IR, value model, bundle digest, and optimistic evolution compatibility checks.
- `pkg/parse` — Direct parser of Blood (`.blood`) automatons and their lowering to IR (no `// temper:generated` text-pasting), and the static type checker.
- `pkg/policy` — Default-deny Cedar-style policy evaluator (`Permit` / `Forbid`), with Dogwood-style clauses on what was done before, the same policy for one caller as a SQL `WHERE`, and sealed secret/integration non-disclosure boundary.
- `pkg/step` — Deterministic guard/apply evaluator, follow-ons, and hash-chained per-record event log.
- `pkg/admit` — Millisecond admission using Blood's `pkg/verify` BFS directly over `temper_step` + Policy & Proof Sheet output.
- `pkg/sealing` — Seals a text to a public key with ML-KEM-768 and X25519 together, and opens it. Its ML-KEM is C, linked in.
- `pkg/remote` — An HTTP client over TLS 1.3, for outbound egress calls.
- `pkg/modules` — Runs an automaton's WebAssembly modules outside the node, and signs and checks requests without one.
- `pkg/sqldb` — Keeps automatons and their records in Postgres or SQLite: the tables of a version and the `ALTER TABLE`s to the next, moves as transactions, lists as SQL, the registry of automatons, and the timers and effects that nodes share out.
- `pkg/serve` — The `temper-blood` command: checks an automaton, and serves automatons over HTTP from any number of nodes that share one database.
- `pkg/gateway` — The `temper-blood-gateway` command: serves automatons' UIs to browsers, signs guests in to the automatons that are there for them and passes records on over WebSockets.
- `apps/unikon-mcp` — The `unikon-mcp-blood` command: UniKon's connector, which gives agents a node's automatons as MCP tools. It is a client of the HTTP API below and nothing in `pkg` knows of it. It holds no key and keeps nothing: each call goes on with the caller's own token, and what Temper refuses is told in Temper's words. Its guides (games, Blood modules, multiplayer, Katagami's looks) are MCP resources: `resources/list` has a line for each, and a client reads one only when it needs it. `--about <file>` has it say another name and other instructions at the start, and gives it guides of whoever runs it, before its own.
- `tools/blood-to-lean` — Writes pure Blood as Lean 4, with machine-checked proofs about the policy and about the separation check of `apps/sydney-atc`.

## Quickstart

Needs Blood `v0.0.25` on the `PATH`, which `mise install` fetches. The demo also needs `curl`, `python3` and ports 18001, 18002 and 18080.

```sh
blood build pkg/serve --release -o /tmp/temper-blood

# Check an automaton: its policy and proofs (exit 0), or the run that breaks a rule (exit 1)
/tmp/temper-blood admit fixtures/watchloop.blood
/tmp/temper-blood admit fixtures/order.blood

# The same, and then have cvc5 prove each rule for every value, not only the sampled ones, and Carcara check the proofs
/tmp/temper-blood admit --smt fixtures/watchloop.blood

# Work the certificates out again, and then have the solver lie in each way there is. And have Lean prove the rewrites
node scripts/verify_proof_certificates.mjs /tmp/temper-blood
node scripts/prove_rules.mjs

# Run watchloop.blood on two nodes, kill -9 one, trip the breaker, evolve it to version 2
bash scripts/demo_watchloop.sh /tmp/temper-blood

# Run two nodes and a gateway, and try what an automaton is given while it runs at both
blood build pkg/gateway --release -o /tmp/temper-blood-gateway
node scripts/verify_live_capabilities.mjs /tmp/temper-blood /tmp/temper-blood-gateway

# Give agents a node over MCP, at http://127.0.0.1:8791/mcp, and try every tool of it end to end
blood build apps/unikon-mcp --release -o /tmp/unikon-mcp-blood
/tmp/unikon-mcp-blood serve --temper http://127.0.0.1:18001 --listen 127.0.0.1:8791
node scripts/verify_unikon_mcp.mjs /tmp/temper-blood /tmp/unikon-mcp-blood
```

By hand:

```sh
mkdir -p /tmp/tb && (umask 077; echo 'probe_token=some-key' > /tmp/tb/vault)
/tmp/temper-blood serve --node n1 --port 18001 --sql-dir /tmp/tb/sql \
  --egress-override target_health=http://127.0.0.1:18080 --vault-file /tmp/tb/vault &

curl -X POST --data-binary @fixtures/watchloop.blood http://127.0.0.1:18001/tenants/lab/automatons
curl -X POST -H 'X-Caller-Role: owner' -H 'X-Caller-Person: ada' \
  -d '{"title":"api","budget":100,"max_retries":2,"req_id":"c1"}' \
  http://127.0.0.1:18001/tenants/lab/automatons/watchloop/Probe/p1/create
curl -H 'X-Caller-Person: ada' http://127.0.0.1:18001/tenants/lab/automatons/watchloop/Probe/p1/events
```

A second node takes another `--node` and `--port`, and the same database, egress overrides and secrets. Either one answers any request. Two nodes on one `--sql-dir` both have to be started with `--shared`.

`admit --smt` uses the first `cvc5` and the first `carcara` on the `PATH`. It exits 1 if the solver finds values that break a rule or if Carcara rejects a proof, and 2 if there is no solver. A rule the solver can't decide is printed as not proved and is no failure.

A solver's `unsat` is not believed. cvc5 has to write its proof down in the [Alethe](https://verit.gitlabpages.uliege.be/alethe/specification.pdf) format, and [Carcara](https://github.com/ufmg-smite/carcara), which shares no code with it, checks each step against the question that was asked. Only its `valid` makes a rule proved. The sheet then names the checker, its time and the SHA-256 of the certificate:

```
Unbounded SMT Proved for all values on 9 moves by cvc5 in 101 ms: within_budget. Spent budget never drops below zero or exceeds the hard ceiling.
  Checked by carcara 1.2.0 in 68 ms, certificate sha256 2d8e459effa09cdaf15f85b57209ce5774861c185a3034c52152e58feb8e0d67
```

`--keep-proofs <new dir>` leaves what that is the digest of: for each rule a `SHA256SUMS` over its questions (`.smt2`), their proofs (`.alethe`) and the rewrites (`rules.eo`). Anybody can check them without this program: `carcara check --allow-int-real-subtyping --rare-file rules.eo <move>.alethe <move>.smt2`.

What is left to trust is Carcara, the translation of the automaton into questions (`pkg/admit/smt_encode.blood`), and that asking about each move is enough. Carcara takes the 76 rewrites of `pkg/admit/proof_rules.blood` for true, so `scripts/prove_rules.mjs` has Lean 4 prove them. A proof with a step that Carcara can't check (it says `holey`), or with another rewrite, proves nothing: the rule is printed as not proved. So is every rule without a `carcara`, and with a `z3` in place of `cvc5`, which gives no proof in that format and only finds what breaks a rule.

Both programs are a prerequisite of the tests, as Blood is: `mise.toml` has the versions (cvc5 1.5.0, Carcara 1.2.0), and `mise install` fetches them. `blood test` then finds them on the `PATH`, in a shell with mise or after `mise exec --`. Without mise, take cvc5 from [its releases](https://github.com/cvc5/cvc5/releases) and build Carcara with `cargo install --git https://github.com/ufmg-smite/carcara --tag carcara-1.2.0 carcara`.

With `--smt-on-admit` a node asks that solver about each automaton and each new version before it deploys it. The answer says in `unbounded` what was proved of each rule. One that some values break is a 422 with the code `SmtCounterexample` and those values, and it is not deployed. So is one with a proof that Carcara rejects, with the code `SmtProofRejected`. A rule that is proved has a `certificate` there. A node doesn't start with it unless `cvc5` and `carcara` are on the `PATH`, and if they can't be run later on it is a 503. The solver may take any message at any time with any values, also ones that nothing in the automaton sends, so it refuses more than the walk does.

### Where records are kept

| Flag | Database |
| --- | --- |
| `--postgres-url postgres://<user>[:<password>]@<host>[:<port>]/<database>[?sslmode=disable]`, or `TEMPER_PG_URL` | Postgres, for nodes anywhere. Each automaton is a schema `app_<tenant>/<name>`, and the registry is `public.__temper_automatons` |
| `--sql-dir <dir>` | SQLite. Each automaton is a file `<dir>/<tenant>/<name>.db`, and the registry is `<dir>/_registry.db`. The directory is one node's: another is told where that one runs, and does not start. With `--shared`, which each of them has to say, any number of nodes on one machine share it |
| `--data <dir>` | The same as `--sql-dir <dir>/sql` |
| `--store <dir>` | An older name of `--data`. It counts for nothing where another flag names the database |

A node takes one of these. A flag comes before `TEMPER_PG_URL`. Others on the machine can read a flag, so a URL with a password is better in the variable.

```sh
export TEMPER_PG_URL='postgres://temper:<password>@db.example.com/temper'
/tmp/temper-blood serve --node n1 --port 18001 --vault-file /tmp/tb/vault
```

### Egress, ingress, secrets and modules

- An egress goes to the address it declares, over `http` or `https`. `--egress-override <egress>=http[s]://<host>[:<port>]` sends it elsewhere.
- What an automaton calls, through an egress or a webhook, has to be on the public internet. Every address that its host has is judged, and the connection is made to one of those, without looking the name up again. This machine, private and link-local ranges, `100.64.0.0/10` (Tailscale's), what clouds tell a machine about itself at, this machine's own public address and the ports of other protocols are refused, also where an IPv6 address has the IPv4 one inside. A redirect is not followed: the answer is handed back.
- `--outbound-allow <file>` lists what may be reached besides, a line each: `192.168.1.20:8123`, `10.0.0.0/8`, `[fd00::/8]:443` or `home.lan`, and after a space the tenant it is for, or none for all of them. It is read at each call. What `--egress-override` names goes anywhere.
- A refused call goes to `refused`, or to `failed` if the call names no such move, and tells a move that takes `why` and `code` the reason and `address_not_allowed`. An egress whose address can never be allowed is in the `advisories` of a deploy, and such a webhook is a 400.
- `temper-blood outbound [--allow <file>] [--tenant <tenant>] <url>` says where a request may be connected to by the same rule, for a program beside the node that sends requests for others.
- `--wasm-dir <dir>` runs `<dir>/<module>.wasm` with `node tools/wasm_runner.mjs`, a process for each run. That path is relative to where the node starts. `--module-runner-cmd <path>` names another program.
- `--module-runner-url http://127.0.0.1:<port>/run` uses a runner that stays up: `node tools/wasm_runner.mjs --serve 127.0.0.1:<port> <dir>`. With `--wasm-dir <dir>` beside it, the modules that automatons bring are put there for it.
- A `RunModule` hands the module its input, and the module's output is what the `applied` move takes its inputs from. A module that fails goes to `failed`.
- An egress's `signer` signs its requests, with the secrets that egress names and no others. The path it gives back has to stay under the egress's `path_prefix`.
- Without a runner a `RunModule` fails. Signing and checking are then done by the node itself, whatever the module would have done: each key in `X-Key-<name>`, and an HMAC-SHA256 of the method, the path and the body in `X-Temper-Signature`.
- Requests to others (the calls of egresses, webhook notices, and what `/send` sends) wait for their answers in the node's own loop, without a worker each. `--requests-max` says how many are under way at once (1024), and `--tenant-requests-max` how many of them are one tenant's (256, and never more than half). A node has at most a third as many as the files that it may open. Calls and notices over that wait in the outbox, and a `/send` over it is a 503 `no_room`. A module that calls egresses waits for each answer in the same way, without a worker. `--calling-modules-max` says how many may be between their start and their end (32, and half of them a tenant's), since each has a thread and some 13 MB in the module runner until it ends. Without a runner that stays up (`--module-runner-url`) each of them has a process and a worker, so there are 16 at most.
- 4 modules, 16 modules that make calls themselves and 3 builds work at once, of which one tenant has 3, 8 and 2 at most. A module that waits for its call is none of the 16. The rest wait their turn. They never hold up another request.
- An egress may give a call 5 minutes (`deadline`) at most. A version that says more is refused, and one that is deployed already gets 5 minutes.
- An egress or ingress may have `params`, a list of `{ name, value }` that its signer or verifier is told in the clear. A node that checks by itself knows `header`, `prefix` and `digest`. It knows no service's own way: that is a module's to say.
- A module declared as `CallingModule(["<egress>", ..])` may call those egresses while it runs, one after another, and no other. The node makes each call as it makes an effect's: it takes that egress's secrets, has its `signer` sign, and sends it. The module hears the status, the headers and the body, with a secret's name wherever the answer repeats the secret, or a word of 8 characters or more that the signer took out of it. The runner asks for the calls at an address on this machine that is there for one run, with a nonce of that run.
- If a node dies while such a module runs and one of its egresses is `at_most_once`, the module is not run again: the outcome is `unknown`.
- A module may come built, as WebAssembly from any language: `source_hash: "@<name>.wasm"`, with the file in base64 under that name in `modules`, or beside the automaton for `temper-blood admit`. The automaton is bound to its BLAKE3. What it has to export is at the top of `tools/wasm_runner.mjs`, and what it is asked in `pkg/modules/protocol.blood`. `temper-blood build-modules <automaton.blood> [--out <dir>]` builds each `@<name>.wasm` that an automaton names from the `<name>.blood` beside it. A node needs no compiler then, and an automaton with its modules may be 8 MiB.
- An automaton may have modules and no record type. It is there to lend them: an ingress of any automaton of its tenant, and with `system/` before the name of any tenant, names one as its verifier, `verifier: "<automaton>.<module>"`. A deploy whose ingress names a module that is not there is a 422.
- A module may come as Blood source. Its declaration then says `source_hash: "@<name>.blood"`, and the source comes with the automaton: as `modules` in the body of `POST /automatons`, or in `<name>.blood` beside the automaton for `temper-blood admit`. The automaton is bound to the hash of that source. The source is one file:

  ```
  namespace module

  pub fn call(input: temper.Input) -> Option<temper.Answer> { .. }
  ```

  The node writes the package `temper` from the declaration, so the source is checked against it:

  | In `temper` | What it is |
  | --- | --- |
  | `Input`, `Answer` | The declared types. A type inside them is named by its place: the items of the answer's list `kept` are `Answer_kept_item`. An `int` is an `i64`, a set is a `Vec`, a map a `Vec` of pairs. A `SigningModule` and a `VerifyingModule` have the same types in every automaton, with the request, `params` and the integration's keys as `secrets`. A `VerifyingModule` answers `Refused`, `Verified`, `VerifiedAt(<ms>)` for a time that was signed too and holds for five minutes, `Reads(<json>)` with what the routes read in place of the body, `Replies(<reply>)` to answer the sender and make no move, or `Answers((<json>, <reply>))` to make the move and answer |
  | `Egress.call(EgressRequest)` | One call, for a `CallingModule` that says `needs { temper.Egress }`. `destination` is a case of `EgressDestination`, which has the declared egresses. The reply is `.Answered`, `.Refused` (not sent), `.Failed` (nobody heard it), `.Unknown` or `.TooLarge` |
  | `Debug.message([u8])` | A message for the runner's stderr. A module that is given keys has nobody to hear it |

  `.None` is no answer, and the run has failed. A source that never names `temper` is `pub fn call(envelope: str) -> str` instead, both the JSON that `pkg/modules/protocol.blood` describes. Such a module makes no calls.

  `--blood-bin <path>` or `BLOOD_BIN` names the `blood` that builds it into `--wasm-dir`, before the automaton is deployed. A source that does not compile, or that asks for files, the network or a clock, is a 422 with the compiler's words. Another node builds it when it first runs it. Building needs a `clang` and a `wasm-ld` that know wasm32, which `BLOOD_CC` and `BLOOD_WASM_LD` can name. A node without `--blood-bin` keeps the source and does not build it.

### Listening to another automaton

An automaton can make a move of its own whenever a record of another automaton moves. The other one's source says nothing of it:

```blood
@temper.subscribe(automaton: "chores", record: "Chore", moves: ["finish"], to: "Board.count", id: "all")
@temper.subscribe(automaton: "chores", record: "Chore", to: "Card.hear")
```

- Without `moves` it is every move of that record type. With `id` it is always that record that hears, and without it the record with the same id as the one that moved. A move declared with `opening` makes the record if it is not there.
- The move takes what it wants of the event by the names of its inputs: `from_id: String`, `from_move: String`, `from_status: String`, `from_seq: i64`, and any other input is the field of that name as the move left it. An input may be an `Option`.
- The other automaton consents in its policy, with `permit automaton on Chore read [phase, title]`. A listener is told what that lets an automaton read of the record that moved and no more: a field it may not read is left out, and of a record it may read nothing of it hears nothing. The move that hears is made by the listening automaton, so its own policy needs `permit automaton on Card moves [hear]`.
- Where the other automaton is deployed, a subscription is checked against it when the listener is deployed: 422 `PolicyIssues` for a record type, a move or a field it does not have, an input of another type, and a record or a needed field that no automaton may read there. One deployed before the automaton it listens to is taken as it is, and hears once that one is there.
- An automaton listens to the automatons of its own tenant and to no others: a source that names one of another, one of `system` too, is a 422.
- A subscription starts and ends with the listener's versions and its retiring. The other automaton is not deployed again.
- A version of the other automaton after its first is checked against the automatons that listen to it, as an import is. One that takes away the record type or a move they listen to, a field they take or its type, or what its policy lets an automaton read of them, is a 422 with the code `BrokenSubscriptions`, and its `issues` name each listener and what it would miss. `"break_imports": true` deploys it all the same, and the answer names them in `broken_imports`, each with the code `BrokenSubscription`. If an import breaks too, the code is `BrokenImports` and the `issues` have both. What a listener lacked before that version holds nothing up, and is in `advisories`. Going back to a version is judged the same way, and retiring the automaton names its listeners in `listened_by`.
- What a listener is told is saved with the move, like an effect, and leaves after the commit. A listener hears of each move once, and of the moves of one record in their order. A move that the listener refuses is not tried again, and one it can't take now (503) is, every 5 seconds, with every later move of that record waiting behind it. Nothing is said about the order of moves of different records.
- A listener that can't take a move for a day is not told of it. The record's later moves are told then, each given up in its turn once it is a day old. Other listeners and the automaton that moves wait for none of this. The node says each time which move it was, and the listener's sheet has a line for each subscription that missed something, under "Moves it was not told of": how many, and when the first of them was made. That line stays for as long as the subscription does.
- Nothing is told again later. A listener that has missed moves reads the other automaton's list, with `$filter=updated ge <that time>`, or `tdata/$events`, as a caller that may read there, and makes its own moves from what it finds. An automaton that is retired, or whose next version listens no more, is told nothing from then on, and what waited for it is dropped and not counted.

## Collections, times and types

`fixtures/dispatch_queue.blood` uses all of this: a job queue with a `Vec<String>` of waiting jobs, a `Set<String>` of workers, a `Map<String, i64>` of their load, and a lease that runs out after 30 seconds.

| Type | Written as | What it takes |
| --- | --- | --- |
| `Vec<T>` / `List<T>` | `[]`, `[a, b]` | `length`, `append`, `contains`, `head` (an `Option`), `tail` |
| `Set<T>` | `Set()`, `Set(a, b)` | `size`, `contains` or `in`, `union`, `exclude`, `add` |
| `Map<K, V>` | `Map()`, `Map(k -> v)` | `size`, `has`, `get` (an `Option`), `put`, `remove`, `keys` |

Each word works as a call and after a dot: `append(xs, x)` is `xs.append(x)`. `length` also takes a `str`. In JSON a list and a set are arrays. A map is an object if its keys are text, and else an array of `[key, value]`.

- **Times.** `ctx.now() + seconds(30)` is a `Time`, and one `Time` less another is a number of milliseconds. Going past 64 bits refuses the move.
- **The caller's user.** `ctx.acting_for()` is an `Option<User>`. `ctx.caller_user()` is a `User`, for a move that needs one, and refuses the move when no person is behind the call. A predicate or a rule can't use it: there, write `Some(self.owner) == ctx.acting_for()`.
- **Types are checked before anything runs.** A text plus a number, a field given another type, a guard that is no `bool` or a comparison of two types is a 422 with the code `TypeErrors` and every place that is wrong.

## Automatons in Blood

`fixtures/counter.blood`, `fixtures/order.blood` and `fixtures/caller.blood` are whole automatons in this form.

```blood
@temper.automaton("counter", roles: ["owner"])

@derive(temper.Entity)
@temper.permit_read("person")
pub struct Counter {
    pub status: CounterStatus,
    pub value: i64 where 0..=1_000_000,
}

pub enum CounterStatus { Active, Locked }
pub enum CounterErr { NotActive, NonPositive, Overflow }

@derive(temper.Transitions)
impl Counter {
    @temper.permit("person")
    pub fn create() -> Counter {
        Counter { status: CounterStatus.Active, value: 0 }
    }

    @temper.action
    @temper.permit("person")
    pub fn add(mut self, by: i64 where 1..=1_000) fails { CounterErr } {
        if self.status != CounterStatus.Active { fail CounterErr.NotActive }
        if self.value + by > 1_000_000 { fail CounterErr.Overflow }
        self.value += by
    }

    @temper.invariant("The value is never negative.")
    pub fn not_negative(self) -> bool {
        self.value >= 0
    }
}
```

`order.blood` also has a predicate, a timer, indexed fields and moves for the owner of a record alone. `caller.blood` has the secrets, egresses, an ingress and the modules.

`@temper.automaton("counter", visibility: "private")` makes the automaton private: it is there only for those its policy has a permit for, as [Private automatons](#private-automatons) says. `"public"` is what an automaton is that says nothing, and its bundle hash is the same.

### What a rule says counts

Everything that is written in a `@temper.permit`, `@temper.permit_read`, `@temper.forbid` or `@temper.cedar` counts, or the version is refused where it stands.

- Conditions that `&&` joins all have to hold, and `||` makes a statement for each side. A term names one caller at most, and is for people if it names none. A `forbid` has to name one.
- A Cedar rule is `permit(principal, action, resource)`, or has `action == Note.edit`, or `action == Note.read`, to be about that alone. Whom it is for and its conditions go in `when { ... }` and `unless { ... }`: one caller, such as `principal.role == "owner"` or `person`, and beside it predicates of the record by name, comparisons such as `resource.text != ""` and `holds(...)`. A rule about everything takes a caller and no condition, and is about each record type, those without a move too. A move that one permits is for those it names: without a rule of its own, a move that makes a record is for every person.
- A statement about the automaton itself is about `propose`, `deploy`, `delete`, `set_standing_policy`, `give_grant`, `take_grant`, `write_vault_key`, `use_vault_key` or `erase_records`, or about `read grants`, `read vault_keys` or `read event_stream`. Nothing asks about `read_proposals`, `set_approver`, `set_envelope`, `hold`, `rename`, `read pending_work`, `read status` and `read commits`, so a new version with a statement about one of those is refused.
- A rule names a predicate or a `@temper.policy` by its name alone, so a predicate may not have the name of another of its record type, or of a `@temper.policy`.
- A `@temper.` attribute that there is none of, one about a rule that stands where nothing reads it, and a part that it does not have are refused. So is `@temper.assert_never`, which nothing holds an automaton to.
- An automaton that an older kernel deployed keeps the rules that kernel read, which had the last of several conditions count alone and passed over those of a Cedar rule. Its source sent again to `evolve` is read anew.

## Policies that look back

A statement may also ask what was done before, in the way Dogwood adds the past to Cedar. A statement without such a clause means what it always did, and its automaton keeps its bundle hash.

```blood
@temper.policy_stmt("forbid agent on automaton deploy when temporal count(evolve, same_caller, within 10m) >= 3")

@temper.action
@temper.permit("agent", when_temporal: "once(agree, same_record, within 10m)")
@temper.forbid("agent", when_temporal: "count(Refund.pay, same_caller, within 5m) >= 5")
pub fn pay(mut self) fails { RefundErr } { ... }
```

| Clause | Holds if |
| --- | --- |
| `once(agree, same_record, within 10m)` | the move was made |
| `since(freeze, thaw, same_record)` | `freeze` was made, and no `thaw` after it |
| `previous(agree, same_record)` | it was the very last move |
| `count(Refund.pay, same_caller, within 5m) >= 5` | it was made that often in that time |
| `not`, `and`, `or`, `( )` | boolean combinations |

- `when temporal` has to hold and `unless temporal` must not, or the statement does not count. With no past, a permit that asks for one permits nothing, and a forbid that asks for one forbids nothing.
- `evolve` is a new version of the automaton, and `*` is any move. Clauses are only about the past, and only on moves and on changes of the automaton: one on a read is refused.
- The log is read in the transaction that makes the move, under a lock. In SQLite every move of an automaton waits its turn anyway. In Postgres a move that some rule looks back for waits for the others of that kind, and any other move does not. So calls at the same time can't get past a cap.

**Rules on a running automaton.** Whoever may deploy the automaton or set its standing policy can put a rule on it and take it off, with no new version. Such a rule only forbids and has to have a clause. It holds from the next move on, on every node, and stays through new versions. An agent that a rule is about can't take it off, whatever roles it has. A person whom the policy lets do so can, also where the rule is about them.

```sh
curl -X POST -H 'X-Caller-Role: owner' -H 'X-Caller-Person: ada' \
  -d '{"id":"tick-cap","statement":"forbid person on Probe move [tick_check] when temporal count(Probe.tick_check, same_caller, within 5m) >= 5"}' \
  http://127.0.0.1:18001/tenants/lab/automatons/watchloop/policies/temporal
curl -X DELETE -H 'X-Caller-Role: owner' -H 'X-Caller-Person: ada' \
  http://127.0.0.1:18001/tenants/lab/automatons/watchloop/policies/temporal/tick-cap
```

## Policies that ask another record

A condition may ask its question of the record that a field names, so a page is for whoever its topic is for, and no list of people is kept twice.

```blood
@temper.policy_stmt("permit role(\"guest\") on Topic read * when is_shared_with_me")
@temper.policy_stmt("permit role(\"guest\") on Page read * when holds(self.topic, is_shared_with_me)")
```

`holds(self.topic, is_shared_with_me)` is whether the predicate `is_shared_with_me` of the record that `topic` names holds for this caller. It is a condition like any other: it may stand in a `policy_stmt`, in `@temper.permit("role(\"guest\") && holds(self.topic, is_shared_with_me)")`, in the `when` or `unless` of an `@temper.cedar`, and in the body of a predicate, with `&&`, `||` and `!` around it.

- The field is a `temper.Id<Topic>` or an `Option` of one. For an id that is kept as a text, name the type: `holds(temper.id(Topic, self.topic), is_shared_with_me)`. A link that is empty, or that names no record, holds nothing.
- It counts on every path: a record, a list and its `count`, a search, a record's past, `$events`, the sockets and moves.
- A condition on a move that makes a record, of this kind or any other, is asked of the record it makes, so nobody puts a page into a topic that is not shared with them. A move with `opening` may find no record and make one: a condition that follows a link is asked of what it makes, and any other of what the move finds, which is the initial record. A move that has a link name another record is asked about where it was, and about where it goes.
- Where the other record changes, those that follow it change for their readers. `$events` and `CHANGES` tell whoever may read them now, and `gone` has the ids of what somebody could read and may no more. Each record that follows is numbered anew in the same transaction, so it takes longer to share a topic of many pages, and no longer to read one.
- The predicate that is asked may itself follow a link, up to 4 in a row. A chain that comes back to where it began is refused when the automaton is deployed, with `LinkCycle`, and a longer one with `LinkDepth`. Only records of the same automaton can be asked.
- It is for policies. A guard, an effect or a rule can't ask it.

## The language

`fixtures/arena.blood` uses what this part describes.

- **How a move starts.** `FirstMove` makes a record, and `Statuses([..])` moves one that is in one of these. `Imported` makes a record out of another place's: `created` and `updated` come from its inputs `first_at` and `last_at`, if it has them. `Opening([..])` moves a record in one of these, or one that isn't there yet, which it finds as the module's `initial`.
- **Types.** `Opt[T]` is `Option[T]`. A sum may begin with `|`, and each of its cases may carry something: `Human(User) | Bot`. `Millis` is an `int`, and `milliseconds`, `seconds` and `minutes` make one. `other::Name` is a type, a case, a constant or a helper of an imported module.
- **Expressions.** Constants, `val` in a block, `match`, helpers of your own (with type parameters too), and `map`, `filter`, `exists`, `forall`, `fold` and `mapBy` with a lambda. A helper can't call itself.
- **Names for callers.** `wire_names` gives a move the name it has over HTTP. `openapi.json` shows that one, and the move's own name works too. The log has the move's own name.
- **New names in a new version.** `@temper.was("asker")` on a record type, a field, a status, a move or an input of a move says what it was called in an earlier version, or what several versions called it: `@temper.was("asker", "author")`. The version that says so first gives the stored records, the log, timers and effects that still wait, and rules put on the running automaton the new names, and the answer to `evolve` lists what was renamed. The attribute may stay: a version whose predecessor has the new name already, and a new automaton, pass over it. Another automaton that imports or listens by the old names goes on doing so, also for inputs and for a list it was given, while the source says them. Requests from outside have to use the new names. A name that something of the same kind has now can't be an old name too. An enum and a record inside a record need no word for another name of their own. A case of an enum that is no status and a field of a record inside a record can't be renamed, and neither can a timer: one that was armed under another name still goes off. Requests that were made before and are repeated with their `req_id` get the answer they had, by the old names.
- **Timers** wait a set time, `WaitFor(seconds(5))`, or one the record gives, `WaitFromRecord` with `<timer>_wait(t)`. A timer or a schedule may name a second move with `refused`, which the automaton itself makes on the record when the timer's own move was refused, so that a record can say what did not happen. The policy has to permit the automaton that move. If it takes an input `why` or `code`, that is the refusal's reason and its code as a caller would have been answered.
- **What is not admitted.** In Blood source a function that takes `mut self` and is no `@temper.action`, a text with `${...}` or the `$name` of something the move knows in it, and a timer's wait that is worked out where it is armed are refused where they stand, since each would be admitted and do nothing of what it says. So is a call on a line of its own that starts nothing, such as `frobnicate(note)`. `self.log.push(x)`, `self.tags.add(x)`, `self.votes.put(k, v)` and `self.votes.remove(k)` on a line change that field of the record. A move's lines take effect in order: a field that is read after the move set it, in an `if` too, is the value it was set to. An automaton that an older kernel deployed keeps running as that kernel read it, lone calls passed over and fields read as they were before the move, since its digest is of that reading. Its next version is read the new way, and its source sent again as it is to `evolve` becomes that version if it reads otherwise now. `format("{} by {}", [a, b])` puts values into a text. A wait in an attribute is written out, as `5000`, `seconds(5)` or `minutes(5) * 2`. A move that no statement permits anybody is admitted, and `advisories` name it, in the answer to a deploy and on the sheet that `temper-blood admit` prints. `advisories` are what the automaton's author should look at. Where the checker itself stopped short, at a run of so many moves or after so many tries, is in `limits` beside them, and asks nothing of the source. `ctx.agent_name()` is the name of the agent that makes a move, and `""` for anyone else. A new version may give an enum that records hold more cases after the ones it had, and may not take one away or move it.
- **Refusing.** In Blood source a `fail` may stand under several `if`s and their `else`s, and is a guard on all that lead to it. A `fail` that names an input, a local or a field, and a `return` before the end of a move, are not admitted, since neither would do what it says.
- **Schedules** are timers too: `CronAt({ schedule: "30 2 * * *", zone: "UTC" })`. The five fields are the minute, hour, day of the month, month and day of the week. Each is `*`, a number, a range `1-5`, a step `*/15`, or several with commas. If both days are given, either will do. The zone is `UTC`, because the kernel knows no other. It fires each time until the record leaves its status or cancels it. Times that passed while no node was up fire once.
- **Records inside records.** A field may be a record type of its own. `{ ...t.spot, name: "x" }` changes a part of it, and in JSON it is an object with exactly its members.
- **Making records.** `Make({ record, id, msg, paths })` sends a move that makes a record. `MakeIfMissing` leaves one that is there as it is. `minted_id(c)` is a new id, which starts with `~`, and no caller may make a record with an id like that. `own_id(c)` is the record's own.
- **Ingresses.** An `Ingress` may have `moves`, each with what the request has to say (a header, or a place in the JSON body like `/payload/id`), the record's id and the inputs. The first that fits is made, and a request that fits none is a 200 that changes nothing. `event_id` says where the event's name is, so that one event counts once.
- **Files.** A field of the type `Blob` or `Option[Blob]` is a file, which goes in and out by `$value` below.
- **Sums in JSON.** A case that carries nothing is `"Bot"`, and one that carries something is `{"Human":"u1"}`.
- **What an automaton does by itself** (a timer, a message, the answer to an effect) is done as whoever set it off. The policy has to permit that caller or the automaton itself, and a `Forbid` for either one stops it. What that caller holds is asked when it is done, not when they set it off: their grants and the lists that name them as they are then, and what their token held them to. One who has lost the role since, or whose token a record stood behind that names them no more, has the move refused, and the node's troubles say so. Only the roles a token itself named stay as they were. If an effect's answer may go on to several moves, the first whose guard holds is made.
- **Other automatons.** `@temper.import(alias: "tally", automaton: "tally", moves: ["Tally.hear"])` names the moves of another automaton that this one may send to, and `temper.send_app(tally, Tally, id, "hear", { what: w }, applied: "told_it", failed: "not_told")` sends one. A `failed` move that takes an input `why` or `code` is given the reason and the code the other automaton refused with. An `automaton` is a name in the same tenant, or `system/<name>` for one that the install has for every tenant. Each node judges this against what the registry has when either automaton is deployed. What is sent has to fit the other's move as it is now: the move is there, each input is of its type, and there is no input more or less, but for one that is an `Option`. Otherwise it is a 422 with the code `ImportIssues`. An automaton that is not deployed yet can't be asked, so the first of two is deployed, and its `advisories` say that nothing was checked. A version after the first that takes away or changes a move which another automaton imports, so that what that one sends no longer fits, is a 422 with the code `BrokenImports`, and its `issues` name each automaton and move. `"break_imports": true` deploys it all the same, and the answer names them in `broken_imports`. What did not fit before that version holds nothing up, and is in `advisories`. A new version of an automaton of `system` is held up by the imports of its own tenant alone. What other tenants import of it is in the `advisories`, by tenant and name, so no tenant can keep the install at an old version.
- **The stream** is for anyone, unless a statement names `ReadsOfApp(AppEventStream)`. Then it is for whom the policy permits.

A record's own walk lets a message, a timer or an answer come at any time and say anything. If a rule breaks that way, it is looked for again in the runs where something in the automaton set off every move. Only a run like that refuses the automaton. Without one the sheet says `Real runs only` and names what would break the rule, and the server still refuses any move that breaks it.

Admission stops at 4,096 states, runs of 12 moves, 60,000 tries or 50,000,000 steps of expressions for each record type, whichever comes first, and the sheet says which. If half of a bound is used up and a status or a move hasn't been reached, the walk goes round the statuses until it has been. One guard or rule that takes more than 10,000,000 steps is a fault, and the automaton is refused.

A rule counts as proved only if it was checked on something. If no input that was tried opens a record, the sheet says `UNREACHED` and `NOT CHECKED` for each rule, the answer to a deploy says `"unreached":true`, and an advisory says why. The automaton is still admitted, so look for it. `admit --smt` tells more about its rules, but a guard that nothing can pass keeps every rule.

## HTTP

| Request | Answer |
| --- | --- |
| `GET /status`, `GET /tenants/<tenant>/status` | `{"ok","node","backend","at","automatons"}`, of every tenant that the caller reaches or of one. `?after=<the at of the last answer>` is held until the list is another than that one, because an automaton or a page came, changed or went, for a minute at most or for `timeout_ms`. It has the whole list again, so what is no longer in it is gone. `backend` is `postgres` or `sqlite`, and each automaton has its `version`, its `surface_version`, its named `pages` as `[{"name","version"}]`, `for_anonymous`, whether its policy permits `anonymous` something, and `for_roles`, the roles it permits something. A private automaton is there for its own callers alone, here and in `/health`, and a token that is for some automatons alone is told of those |
| `GET /search?q=<words>`, `GET /tenants/<tenant>/search?q=<words>` | `{"ok","hits","more","unread"}`: the records that have every word at the start of a word in their texts, in all the automatons of the caller's tenant or of one. A hit is `{"app","record","id","title","status","updated","where","words","in_title"}`, with the text around the words and the field it is from. Those with the words in their title come first, and then the last changed. A record is found only by what the caller may read of it. `&apps=<name>,<name>` looks into those alone, `&first=<name>` begins with one, `&top=` is how many hits to give in all (30, at most 200) and `&each=` of one automaton. `more` names the automatons with hits that are not here. The search ends after 50 ms, or `&timeout_ms=` if that is less, and `unread` names the automatons it did not get to: ask again with those in `apps` |
| `GET /healthz` and `GET /readyz` | 200 while the node answers, and while it can reach its database. For anyone |
| `GET /health` | This node and the automatons in the database, as `automatons` and once more as `apps` |
| `POST /automatons` | The automaton as Blood source text (`.blood`), or `{"source","modules"}`, where `modules` is `{"<name>.blood":"<source>"}` and may be left out. 200 with the proofs, 422 with the counterexample, 409 if another automaton has the name, or 403 from a caller who is none of the node's `--creators` |
| `POST /automatons/<name>/evolve` | `{"base_version","source","modules","break_imports"}`. A module's source that is not sent again stays. A source that is the one already there makes no version and is answered with the one that is. 200, 409 for a stale base, 422, or 403 unless the caller may both propose and deploy. `break_imports` may be left out, and with `true` a move that another automaton imports, or what one listens to, may go |
| `GET /automatons/<name>/sheet` or `/$sheet` | The policy and proof sheet as text, with a state diagram for each record type. `/$sheet` with `Accept: application/json` gives `{"lines":[..]}` |
| `GET /automatons/<name>/openapi.json` | The automaton as OpenAPI 3.1: its records, its moves with their inputs, and which egresses and ingresses read which secrets |
| `GET /automatons/<name>/stream` | The automaton's moves as server-sent events, for as long as the connection stands |
| `GET /automatons/<name>/ws` | The same moves over a WebSocket, with what the caller may read of each record, and each new version and page |
| `POST /automatons/<name>/surface` | The automaton's page, as it is. 200 with its `surface_version`, which stays what it was if that is the page already there, or 403 unless the caller may deploy the automaton |
| `GET /automatons/<name>/surface` | That page, with its version in `X-Temper-Surface-Version`. 404 if there is none |
| `POST /automatons/<name>/surfaces/<page>?title=<text>&kind=<page or widget>` | One more page of the automaton, under a name of up to 32 small letters, digits, `-` and `_`, in place of the one of that name. `kind` says whether it is opened by itself or put in a frame, and is `page` if left out. 200 with `{"ok","automaton","page","version"}`, 400 for a name, a `title` (128 bytes) or a `kind` that can't be one, 409 `too_many_pages` past 16 of them, or 403 as for `/surface` |
| `GET /automatons/<name>/surfaces/<page>` | That page, as for `/surface`. 404 `no_such_page` if there is none. The gateway has it at `/tenants/<tenant>/apps/<name>/pages/<page>`, beside the automaton's own at `ui/` |
| `GET /automatons/<name>/surfaces` | `{"ok","automaton","surface_version","pages":[{"name","title","kind","content_type","version","updated_at"}],"records":[{"name"}]}`, the pages by name, for anyone the automaton is there for. `records` are the types that this caller may read some records of, in the order of the source |
| `DELETE /automatons/<name>/surfaces/<page>` | Take the page away. 200, 403 as for `/surface`, or 404 |
| `GET /automatons/<name>/policies/temporal` | The rules put on the running automaton, each with who asked for it and what it means in words. 403 unless the caller may change them |
| `POST /automatons/<name>/policies/temporal` | `{"statement","id"}`, where `id` may be left out. 200 with the rule, 400 for one that is not such a rule, or 403 |
| `DELETE /automatons/<name>/policies/temporal/<id>` | Take the rule off. 200, 403 or 404 |
| `GET /automatons/<name>/versions` | `{"ok","automaton","current_version","versions":[{"version","bundle_hash","admitted_at","surface_version","pages","source"}]}`, first to last. `surface_version` and `pages` are what it had when it came. 403 unless the caller may deploy the automaton |
| `POST /automatons/<name>/rewind` | `{"target_version","break_imports"}`. Deploy that version's source again, as the version after the last. The pages stay as they are. As for `/evolve`, and 404 if there was no such version |
| `POST /automatons/<name>/replicate` | `{"new_name","tenant"}`. The `tenant` is the automaton's own if it is left out, and another is for whoever looks after the install, who may keep the name there. Deploy the same source and pages as version 1 of another automaton. 200 with the proofs, 400 for a name that can't be one, 409 for one that is taken there, or 403 unless the caller may deploy the automaton and, where the node names its `--creators`, is one of them |
| `GET /automatons/<name>/grants` | `{"ok","grants":[{"id","subject","issuer","kind","value","expiry_ms","granted_by","created_at"}]}`, of those that count now |
| `POST /automatons/<name>/grants` and `/grants/take` | `{"subject","role","expiry","issuer"}`. Give someone a role or take it back. 200 with its `position`, 400, 403, 422, or 404 for one that is not held |
| `GET /automatons/<name>/vault` | `{"ok","keys":[{"handle","version","updated_at","for"}],"seal_to"}`, and never what a key is. `seal_to` is the public key that one may be sealed to before it is sent |
| `POST /automatons/<name>/vault/<key>` and `DELETE` | The key as it is, with `x-temper-vault-version`, and `x-temper-vault-for` to pin it. With `Content-Type: application/vnd.temper.sealed` it is the key sealed to `seal_to`. 200 with its new `version`, 403, or 409 with the `current` version |
| `POST /automatons/<name>/send` | Send the body to the address in `x-temper-send`, with the automaton's keys in it, and answer with what came back as it comes. 403, or 422 `no_such_key`. See [Keys](#keys) |
| `POST /api/authorize` | `{"app","moves":[{"set","id","action","input"}]}`. What would come of each move, and none is made |
| `DELETE /automatons/<name>` | Retire the automaton for good. 403 unless the caller may delete it. After it, every request for the automaton is a 410. `imported_by` in the answer names the automatons of its tenant that import it, whose messages to it fail from then on, and `listened_by` those that listen to it, which hear of nothing more |
| `POST /automatons/<name>/erase` | `{"records":{"<Record>":["<id>"]}}`, up to 1,000 ids. Erase those records for good, all of them or none. 200 with how many there were as `erased`, 403, or 404 for a type that is none. See [Erasing](#erasing) |
| `DELETE /tenants/<tenant>` | Drop the tenant with every automaton it has and all they hold. 200 with the `automatons` there were, or 403 unless the caller looks after the install. See [Erasing](#erasing) |
| `POST /automatons/<name>/<record>/<id>/<move>` | The move's inputs, with an optional `req_id`. 200, 409 for a record in another status, 422 with the automaton's own refusal, 400, 403, 404, or 503 while the database can't be reached |
| `GET /automatons/<name>/<record>/<id>` | The fields this caller may read |
| `GET /automatons/<name>/<record>/<id>/events` | The log, and whether its hash chain holds |
| `GET /automatons/<name>/<Record>` | `{"rows":[{"id","position","fields"}],"next","count"}`, of what this caller may read |
| `GET /automatons/<name>/<Record>('<id>')` | `{"id","fields","position","event_seq"}`. The fields have `created` and `updated` among them, in milliseconds. Beside them `first_event_` and `last_event_` with `via`, `by`, `for` and `agent_type` say who made the record and who moved it last |
| `POST /automatons/<name>/<Record>('<id>')/App.<move>` | The move's inputs. An `Idempotency-Key` header does what `req_id` does, and comes before it. After `tdata/` it has to be there |
| `POST /automatons/<name>/tdata/<Record>/App.<move>` | A move that makes a record, under a new id, which is the answer's `id` |
| `PUT /automatons/<name>/<Record>('<id>')/$value` | The bytes of the record's file, as they are. It makes the one move that takes a file |
| `POST /automatons/<name>/<Record>('<id>')/$value` | `{"origin","input"}`, both of which may be left out. An address that the file can be sent to without a token, below |
| `GET /automatons/<name>/<Record>('<id>')/$value` | Those bytes, for a caller who may read the field. With `Range: bytes=<from>-<to>` a part of them, as a 206 |
| `GET /automatons/<name>/tdata/$events?set=<Record>&after=<n>` | `{"rows":[{"id","position","fields"}],"after","several_actors","gone"}`, the records that changed after position `n`. `gone` is there if something is |
| `POST /automatons/<name>/webhooks` | `{"url","secret_key","records"}`. Have an address hear of the automaton's moves |
| `GET /automatons/<name>/webhooks`, `DELETE /automatons/<name>/webhooks/<id>` | The addresses, and an end to one |
| `POST /tenants/<tenant>/apps/<name>/hooks/<route>` | Make the move of an `Ingress`, for a request whose signature holds. A `GET` goes to the verifier too, and may only be answered by it. The gateway has both at the same path |
| `GET /automatons/<name>/hooks` | `{"ok","hooks":[{"name","path","keys":[{"handle","is_set"}],"deliveries"}]}`: where each route is reached, whether its keys are there, and what came to it lately. 403 unless the caller may deploy the automaton |

`/apps` is the same as `/automatons` in every path. Clients that know the older word go on working, and answers still call the automaton's name `app`.

Every automaton is of one tenant, and has its name there: `/tenants/<tenant>/automatons/<name>`. Each path above that starts with `/automatons` also works after `/tenants/<tenant>`, and without that it is about the tenant that the caller's token names. With neither it is a 400 `no_tenant`.

The `<Record>` paths are UniKon's, and also work with `tdata/` before the record type. Without it, a list needs a record type that starts with a capital.

A refusal is `{"ok":false,"code","names","why","reason","retryable","would_pass"}`. `reason` opens with the kind of refusal where the policy made it (`NoMatchingPermit: `, `ExplicitForbid: `), and `why` is the same sentence without that word. A caller whom no permit lets make a move is told the move and the roles they hold, and nothing of the policy. `names` is the move, field or rule it is about. These are the codes of moves and reads. Other paths have some of their own, such as `malformed_body`, `bad_grant` or `stale_version`.

| Status | Codes |
| --- | --- |
| 400 | `bad_input`, `unknown_property`, `top_past_its_limit`, `no_idempotency_key`, `reserved_idempotency_key` (one that starts with `hook/`), `also_authorize_read_only` |
| 401 | `no_credential`, `malformed`, `bad_signature`, `expired`, `unknown_issuer`, and `not_verified` for a hook |
| 403 | `not_allowed`, by the policy. `would_pass` is `{"kind":"callers"}`. `not_a_member` where the automaton is for the people on its lists alone and the caller is none of them |
| 404 | `no_such_automaton`, `no_such_record`, `undeclared_action`, `undeclared_set` |
| 409 | `wrong_status` with the statuses that would do in `would_pass`, `record_exists`, `key_conflict` for a key that was used for something else, `conflict` |
| 410 | `gone` |
| 422 | `guard` and `rule`, in the automaton's own words |
| 503 | `unavailable`. Send it again with the same key |

A record's `position` is 0 with its first move and one more with each after it. `event_seq` is the same counted from 1. The answer to a move also has the `actor` (the record's id), its `chain_head`, the `bundle` that made it, and `mark`, which is `recorded`, or `replayed` if the key was used for this move before. Every answer about an automaton names its bundle in `x-temper-bundle`, and `openapi.json` in `info.version`.

### Lists

- `$top` is 1 to 1,000, and 50 if it is left out.
- `$filter` compares a plain field with a value, as `field eq 'text'` or `spent gt 10`, or with `null` by `eq` and `ne`. It takes `eq`, `ne`, `gt`, `ge`, `lt` and `le`, and `and`, `or` and brackets. `status` stands for the status field, and `id`, `created` and `updated` work too. A quote in a text is written twice. A value of another type than the field's is a 400. `contains(title,'text')` finds a text in a field in small letters or capitals, and `contains(*,'text')` in any field that holds a text. A field the caller may not read matches nothing.
- `$orderby` is any of these fields, with `asc` (as it is without) or `desc`, and commas between several. Without it a list is in the order the records were made.
- An optional field can be compared by `eq` and `ne` alone, and a list can't be sorted by it.
- `$skip` leaves out so many records.
- `next` is a query for the page after, `?$skiptoken=<cursor>`. Send it with the same `$orderby`. `$cursor` takes it too, whole or only the cursor.
- `$select` names the fields to show. Any other option is a 400.

### Changes

`$events` tells a client which records of one type have changed, and none is missed between two requests. Without `after` it answers at once with the records that changed last. Each answer has the `after` to ask with next. If nothing the caller may read has changed since, the request is kept until something does, on whichever node that is, and after 60 seconds, or `timeout_ms` if that is less, it is a 200 with no rows and the same `after`. A record that changed several times is there once, as it is now. `$top` is at most 1,000, and 100 if it is left out. `gone` has the ids of those that the caller could read before and may no more, because the record or one that its policy asks about has changed. How far a record's past is looked at for this is its last 16 moves. A record that they never could read is not in the answer, and nothing says so. Nor does anything where what the caller holds has changed, such as a grant: read the list again then.

With `Accept: text/event-stream` the answer goes on, for up to 64 types at once, each with a `set` and its own `after` behind it. Each `answer` event is `{"set","status","body"}`. `set=<Record>&id=<id>` follows one record: its events have that `id`, and as `body` what a `GET` of the record would answer the caller then. There is one at once, and one whenever the record has moved or the caller is to be answered with another status, for whatever reason.

### Asking first

`POST /api/authorize` takes up to 64 moves. Each answer has `allowed`, the record's `position` and, for a move that would not be made, the `refusal` it would get. It looks at the policy, the record's place, the guard and the rules as they are at that moment. Nothing is written, no timer is set and no egress is called, and a move that is made later may still be refused. `tenant` says whose automaton `app` is, where that is not the caller's own tenant. With `people`, up to 64 names, the answer is `{"people"}`: those of them who could make every one of the moves themselves, with no agent between. Only whoever looks after the install (`--installers`) may say either.

### Callers

Set `TEMPER_JWT_SECRET`, or `TEMPER_JWT_ES256_PUBLIC_KEY` for tokens signed with ES256, and a caller is who their `Authorization: Bearer <jwt>` says, and no one else. The token has an `exp`, which holds to the second. `sub` is the person, `agent` and `agent_kind` the agent, and `roles` and `groups` are lists. With `TEMPER_JWT_AUDIENCE` it also has to name that audience in `aud`, and with `--jwt-issuer` or `TEMPER_JWT_ISSUER` that issuer in `iss`. A request with no token is anonymous, one with a bad token is a 401, and deploying a new automaton needs a token.

Every such token names the tenant it is for in `tenant`. One that names none is a 401 `no_tenant`.

Without either the caller is named by `X-Caller-Role` and `X-Caller-Group` (several with commas), `X-Caller-Person`, `X-Caller-Agent`, `X-Caller-Agent-Kind` and `X-Caller-Tenant`, and these are believed. With none of them the caller is anonymous.

**An agent's cap.** `allowed_roles`, `hired_roles` or `only_roles` in a token is a list of roles, and that caller is then allowed nothing but by these. With several, a role has to be in each. A statement for a group, a person or anyone at all does not permit them. An empty list allows nothing. `"only_roles": "all"` caps nothing. `"only_roles": "held"` caps the agent at whatever roles its person holds at each request: it is let by those and by nothing else, and still changes nothing of an automaton itself. A caller with a cap is hired to use an automaton and changes nothing of it, whatever its roles may: no new version, no surface, no webhook, no rewind and no retiring, and the 403 says so. An agent that is to build has a token with no cap and with no more roles than it should have.

**A delegation.** `delegation` in an agent's token is the id of whatever its issuer keeps of the leave it acts by. The log then names the agent `<agent>@<delegation>`, and so does a rule that counts what the same caller did.

**A token that a record stands behind.** `delegation_in` in a token names a field of a record of an automaton of the token's tenant or of `system`, as `<automaton>/<Record>/<id>.<field>` or `system/<automaton>/<Record>/<id>.<field>`. The node reads it with every request, and takes the token only while that field names the token's person: as a user, in an option, or in a set, a list or the keys of a map. Otherwise the answer is a 401 with the code `delegation_ended`, on every path, and whatever is held for the token ends within a second: a stream, a socket, and a request that waits, which is answered with that 401. So an issuer signs such a token once and for as long as it likes, for a program that can't ask for a new one, and whoever the record's policy lets change that field ends it at once. The record's policy need not let the caller read the field, and the token still gives nothing: its caller is allowed what its person holds then, less what `only_roles`, `only_moves` and the automatons hold it to.

**A token's tenant.** A token reaches the automatons of its `tenant` and those of `system`, whose own policies say what for. Any other is a 403 `names_another_tenant` on every path, and no list names it. Its `roles` and `groups` count in its own tenant alone: in an automaton of `system` a caller of another tenant holds what they are granted there, and nothing else. What it deploys is of its tenant.

**A token for some automatons.** `only_automatons` in a token is a name in its tenant, or a list of names, with `system/<name>` for one of `system`, and that caller is then held to those automatons, whatever their roles are. At any other one every request is a 403 `bound_to_another_app`, before anything is read or done: its records and lists, its stream and its socket, its pages, its sheet, `/api/authorize` about it, and the address a file is sent to. A name that no automaton has is the 404 it is to anyone, and so is a private automaton that the token does not list. `/health` and `/status` name the caller's own automatons and no others. Such a token deploys a new automaton, or replicates one, only under a name that it lists. An empty list is for none. The node checks this where it lets a request in, so it holds on every path and for whatever is in front of the node: the gateway and `unikon-mcp-blood` pass a caller's token on as it came. What an automaton sends to another and hears of it, it does for whoever deployed it, so such a token deploys no source that imports an automaton it does not list or subscribes to one: not as a new automaton, a next version or a bundle, and not by replicating one or bringing a version back. That is a 403 `bound_to_another_app` too, and it is the whole source that counts, whoever deployed the version before. What an automaton of theirs sends and hears within those is not held back.

**A token for some moves.** `only_moves` in a token is a list of `automaton/Record.move`, with the automaton named as in `only_automatons`, or `automaton/Record.*` for every move of a record type, and that caller then asks for those moves and no other. Any other move is a 403, whatever their roles are, and so is every change of an automaton itself: a new version, a grant, a rule, a key, a page, a webhook. Such a token deploys no automaton. It reads what its holder reads, and each move still has to be one that the policy lets them make at that time, so it only ever takes away. What a move sets off is the automaton's doing and is not held back. An empty list is for no move. With `only_automatons` both hold.

**Two readers at once.** With `X-Temper-Also-Authorize`, a read of a record, a list, a log or a file shows only what both callers may read, and is a 403 if that is nothing. With any other request than a `GET` it is a 400, and each of the callers has to reach the automaton. Where callers have tokens the header takes a token, or several with commas between. Elsewhere it takes a JSON object with a token's claims, or `person=kim; group=staff`.

`TEMPER_AUTH_TOKEN` is one bearer token for the whole node. Every request but a `GET` has to bring it, or a caller's token if there is a key to check those with.

**Who makes automatons.** A new automaton has no policy to ask yet. With `--creators 'role(builder),agent_kind(constructor)'` only the callers that the list names deploy one, each named as a policy names them: `role(<name>)`, `group(<name>)`, `person`, `agent`, `agent_kind(<kind>)`, `platform` or `anonymous`. An agent with a cap counts as it does for a `permit`. Anyone else but whoever runs a node for tenants gets a 403 `not_allowed` from `POST /automatons`, from `/replicate`, and on a node for tenants from `POST /tenants/<tenant>/apps` and from an automaton's first bundle. Once an automaton is there, its own policy alone says who deploys its next versions. A caller who only brings `TEMPER_AUTH_TOKEN` is `anonymous`. Without the flag, whoever gets in may.

### Tenants

An automaton is `<tenant>/<name>`. The name of a new one is up to 64 small letters, digits and `_`, with a letter first, and any other is refused with `bad_name`. Two tenants may each have a `lunch`, and nothing of the one is the other's: not its records, versions, pages, keys, grants, timers or sockets, which are kept in a file or a schema of their own. A tenant's name is up to 64 small letters, digits, `-` and `_`, and starts with a letter or a digit. It is made by the first automaton that is deployed there, except on a node that is run for tenants.

A source, a grant and a token name an automaton as its own tenant does: `lunch` is the one in the same tenant. No word names one of another tenant, so nothing has to be checked when a message leaves or comes.

**The tenant `system`** is for what an install has one of, such as the record of who is in which tenant. Every tenant's automatons, grants and tokens may name one there as `system/<name>`: import it, take a list of its records, have it stand behind a token. What it lets them do is its own policy's to say. `permit automaton` is for its own tenant, `automaton(*)` for any tenant's, and `automaton(lunch)` for its own `lunch`, so a policy of `system` names no tenant's automaton by name: it takes them all and reads `ctx.sender_tenant()`. A person or an agent whose token is of a tenant has it in `ctx.caller_tenant()`, which a predicate may read: an automaton of `system` that keeps something of each tenant's holds them to their own with `forbid agent on Room read * when is_elsewhere`, where `is_elsewhere` is `as_text(ctx.own_id()) != ctx.caller_tenant()`, or compares it with a field that says whose the record is. An automaton of `system` can answer what a tenant's sends it, and names no tenant's automaton itself, to send to it, listen to it or take its lists. Nobody listens to another tenant's, those of `system` included.

**What their person has to hold.** With `--maker-roles system/<name>/<Record>.<field>=editor,admin` a caller also has to hold one of these roles in the tenant that the new automaton is for: by their token, or by the <Record> whose id is the tenant's, whose <field> maps each person to their role. It is read at each deploy, so an agent of somebody who is a viewer there, or is taken off the list, makes none. Whoever looks after the install always may.

**Who looks after the install.** With `--installers 'role(installer)'`, which names callers as `--creators` does, a token of the tenant `system` whom it names reaches every tenant's automatons, and its roles count in each. Such callers alone make automatons of `system`, make one in any tenant by `POST /tenants/<tenant>/automatons`, and copy one into another tenant by `/replicate` with a `tenant`. Everybody else makes them in their token's own tenant. A token with `only_automatons` or `only_moves` is no installer's, whatever its roles. On a node that checks no tokens it is whoever names no tenant.

**Who retires automatons.** With `--retirers 'role(installer)'`, which names callers as `--creators` does, those callers alone retire an automaton that has a version, whatever its own policy says of `delete`, and everyone else gets a 403 `not_allowed`. Whoever runs a node for tenants always may. Without the flag, each automaton's policy says who.

With `--platform-issuer <file>` a node is run for tenants. The file has four lines: the issuer of whoever runs the node, the id of their P-256 key, and its `x` and its `y` in hex. Callers are then nobody without a token, and a token counts only by what its `iss` and `aud` are bound to together. The platform's own tokens are for the audience `platform`.

| Request | Answer |
| --- | --- |
| `POST /tenants` | `{"tenant"}`, a new one. The platform only |
| `POST /tenants/<tenant>/issuers` | `{"issuer","audience","keys":[{"kid","crv","x","y"}],"signs_people_in","manages_apps","agent_kinds","app"}`. Take that issuer's tokens for the tenant's automatons, or for `app` alone. 200 with its `position`, 409 `already_recorded`, or 409 `pair_claimed` if another tenant has the pair. The platform only |
| `POST /tenants/<tenant>/apps` | `{"readable_name"}` with an `Idempotency-Key`. `{"app"}`, an automaton with no version yet, for a caller whose issuer `manages_apps`. 409 `name_taken` |
| `POST /tenants/<tenant>/apps/<name>/bundles` | The next version as a bundle, below |
| `GET /tenants/<tenant>/status/<name>?after=<version>` | `{"version","app","tenant","readable_name","state","bundle","adopted_through","next_due_ms","nodes"}`. With the `version` of the last answer it is held until something else is there to say, for a minute at most. The platform only |
| `POST /tenants/<tenant>/apps/<name>/hold` and `/serve` | Stop the automaton's timers and calls, and let them go on. Requests are answered meanwhile. The platform only |

On such a node the tenant of a token is the one that its issuer is bound to, whatever else it says, and no token names `system` unless an issuer is bound to it.

A person is known to an automaton by the SHA-256 of their issuer and their `sub`, which is `caller` in the answer to `/api/authorize` and what `User` fields hold. A token's roles count for nothing on such a node: roles come from grants. With `client_id` the caller is that agent, acting for `sub`, and its `agent_kind` counts if the binding lists it. A token for another tenant's automaton is a 403 `names_another_tenant`, and one that is bound to one automaton is `bound_to_another_app` at any other. A token's own `only_automatons` holds it to fewer still, and it then makes no automaton by `POST /tenants/<tenant>/apps`, whose name nobody chooses.

With `--creators`, a tenant's caller makes an automaton only if the list names them and their issuer `manages_apps`, and that holds for `/replicate` too. Their tokens bring no roles, so `role(..)` names none of them. Whoever runs the node always may, whatever the list says, so `--creators platform` leaves it to them alone.

**Bundles.** A bundle is the source alone, or several files, each as `<length in bytes> <path>`, a line break, the text and a line break. `.blood` files that are not the source are modules, and files that nothing here reads are `skipped` in the answer. Every version after the first has a file `parent` with the hash of the one that is served. The hash is the SHA-256 of 21 and of the bundle's length, each as 8 bytes with the highest first, and then of the whole bundle. `x-temper-claimed-bundle` is what the sender thinks it is, and another one is a 422 `claimed_hash_differs`. The automaton's maker sends the first version, and from then on its policy says who may propose and deploy. A bundle that is not admitted is a 422 `refused_by_admission` with `why`, and the version before it stays. `?check_only=true` says what would come of it and deploys nothing. `?break_imports=true` is what `break_imports` is for `/evolve`.

### Private automatons

An automaton whose source says `visibility: "private"` is there only for its own callers. A caller is one of them if some `permit` of its policy counts for them: one for a role or a group that they hold, by their token or by a grant that counts now, or one for what they are, a `person` or an `agent`. What the permit is for and what else it asks does not matter, and neither does a `forbid`. An agent's cap counts as it does everywhere. Whoever runs a node for tenants is always one of them, and so is whoever made the automaton there. A policy that permits `anonymous` or every `person` something has made the automaton theirs too: `anonymous` is whoever brings no token, or one that says `"guest": true`.

To anyone else it is not there. Every path under `/automatons/<name>` and `/api/authorize` answer what they answer for a name that no automaton has, with the same status, body and headers: the pages and the surface, the sheet, `openapi.json`, the versions, the stream, the socket and the records. A token for another automaton gets that 404 in place of its 403. `/health` and `/status` leave the automaton out. A request to one of its hooks that is not believed is the same 404.

- A node with `--all-private` keeps every automaton private, whatever its source says. One that is for the public says so in its policy, with a permit for `anonymous`.
- **Whoever runs the node may say which automatons are public.** With `--public-apps system/<name>/<Record>.<field>[,system/<name>/<Record>/<id>.<field>]` every automaton is private, and to somebody who is not signed in only those are there that the <Record> whose id is the tenant's names in its <field>, while the second field, if one is given, is true. What a policy permits `anonymous` counts there and nowhere else. An automaton that is for the people on its lists alone is open to strangers once it is named, and still to nobody signed in who is on no list. Both records are read with each request, and a watch is judged again when either moves.
- The policy and the grants are asked with each request. A grant counts from the next one on. A new version may make an automaton private, or public again, and that holds from the next request on at every node.
- A socket stays open through a new version for a caller who may still read something, who is then one of its callers, and is closed with 1008 for one who may not, as after any new policy.
- An automaton that is not private costs no more than before. For a private one a request reads its caller's grants once more, and `/health` and `/status` read them for each private automaton there is.
- A page of a private automaton needs a caller. A browser that is sent to its address brings no token and gets the 404, so a client has to fetch the page with the caller's token and show it itself. The gateway passes a request for a page or under `/api` on to Temper as it came, and Temper answers that caller. `GET /api/automatons` is what Temper's `/status` lists for whoever asks, and `GET /api/tenants/<tenant>/automatons` what `/tenants/<tenant>/status` does. Both take `after` and `timeout_ms` too.
- The gateway opens a socket on a record for whoever brings a token, and reads the record and the document that says what its fields are with that token. A caller that Temper has no such record for is sent a snapshot of none, as for a record that is missing, and nothing after it until a read of their own finds one. From then on each socket hears of it by its own token. A socket is sent `EVOLVED` for the automatons that Temper lists for the gateway itself.

### Grants

A grant gives a caller something on top of what their token says, from their next request on. The body has a `subject`, which is a token's `sub`, and one of these:

- `role` and `approver` give a role of the automaton, and `group` and `class` one of its groups. The policy speaks of roles and groups only.
- `ownership`, with `"owner"` or a role that may deploy the automaton, gives every role that may.

**A role that a record of its own names the holders of.** `@temper.role(name: "owner", held_by: "Server/main.owners")` in a source says that whoever the field `owners` of its record `Server/main` names holds the role `owner`, in every type of record it has, from their next request on. The field is a `Set<User>` or a list of them, a `User` or an `Option<User>`. So who holds the role is kept once, where moves, rules, history and pages have it: a move changes the field and gives nothing. No grant gives such a role: one that is asked for is a 422, a `temper.give_grant` of it in the source is refused, and one from before the version that says this counts for nothing, though it is listed and can be taken back. A token's own `roles` count as they do. A record that is not there names nobody.

**Roles from a record's list.** A grant with `listed` and no `subject` is for everyone that a record of another automaton names: `{"listed": "<automaton>/<Record>/<id>.<field>"}`, or `system/<automaton>/...` for one of `system`, where the field is a map from people to names. Each person in it holds the role of the automaton that the map names for them, if the automaton has a role of that name, and whoever is not in it holds nothing by it. The record is read with each request, so a change of the list counts from that person's next request on, on every path, with nothing to tell the automaton or the token. One grant is enough however many are listed, and nothing is written when the list changes. Giving a list that the automaton holds already is a 200 with `"held": true` and changes nothing. A field that only says who, a `Set<User>`, a list of them or a `User`, is given with the role that each of them holds: `{"listed": "system/<automaton>/<Record>/<id>.<field>=<role>"}`. A person is found in it by what a `User` field calls them. Whoever gives the grant has to be able to read that field of that record themselves, so a grant tells nobody who is on a list. A list that is gone, or an automaton that is, names nobody. What a token's `only_roles`, `only_automatons` and `only_moves` hold an agent to still holds.

**An automaton for a list's people alone.** A grant with `members` in place of `listed` gives the same roles, and the automaton is then for the people on that list and for nobody else: `{"members": "<automaton>/<Record>/<id>.<field>"}`. For anyone the list does not name no permit counts, whatever it is for and whatever their token says: not one for a role they hold, for any person, or for anyone at all, and that holds for an agent that acts for them and for somebody who says no name. A private automaton is not there for them. Whoever runs the node is still let. With several such grants, one list that names the caller is enough. A list that can't be read names nobody, so nobody is let then. Whoever watches an automaton by a list is let go of once they are off it: their socket is closed with `Not allowed any more` and their stream ends, at once where the node hears of the change and at its next look otherwise, within a second.

**A list that a move gives.** A move gives another automaton the list of its own record, or takes it back, as it gives a person a role: `temper.give_grant(to, members(hands))` and `temper.take_grant(to, listed(hands))`, where `to` is the other automaton, `<name>` or `system/<name>`, and `hands` a field of the record. It is written with the move and carried out after it, as a message to another automaton is, and `applied` and `failed` name the moves that hear what came of it. Its policy has to let this one by name: `permit automaton(<name>) on automaton give_grant`, and the same for `take_grant`. `permit automaton` without a name is for what an automaton does by itself and lets no other one say who its people are. An automaton that is not there, or that does not let it, turns it away, and nothing is changed there.

**Who a message is from.** The move that a message from another automaton sets off is made as the automaton that sent it, and as nobody else: `ctx.sender_automaton()` is that automaton's name in its tenant, which only the node says and which is `""` in a move that no automaton sent, and `ctx.sender()` the id of the record that sent it. A policy lets one automaton by name with `permit automaton(<name>) on <Record> moves [...]`, where `permit automaton` lets every automaton of the tenant and `permit automaton(*)` any that can send here at all, which in `system` is every tenant's. `permit itself on <Record> moves [...]` lets the automaton whose source says it and no other: that is what its own timers, effect answers and messages to its own records need. Admission lists under `advisories` each `permit automaton` that another automaton's message could use, unless the move turns messages away or reads `ctx.sender_automaton()`.

An automaton of `system` that hears from one of another tenant has that tenant in `ctx.sender_tenant()`. It is `""` for this automaton itself and in a move that no automaton sent.

**Who began it.** Every move knows who began what led to it: the person, and the name and kind of their agent if an agent made the first move. A person's or an agent's own move began with them. A timer, an effect's answer, a message to another automaton and what a subscriber is told all carry it on unchanged, through any number of automatons, and it is kept with the timer or the effect, so it is the same after a restart or a late delivery. A move reads it as `ctx.origin_user()` (`Option<User>`), `ctx.origin_agent()` and `ctx.origin_agent_kind()` (`""` if there is none). Only the node sets it: no input and no sender can. It is there to show and to keep, and gives nothing: a move that another automaton sends is still made as that automaton, the policy is decided without it, and a predicate that reads it is refused.

`expiry` is in milliseconds since 1970. After it the grant counts no more, with no request to end it. `issuer` is the `iss` of the tokens it is for, and the giver's own if it is left out. Whoever runs a node for tenants has to name it. The policy says who may give and take, by `AppGiveGrant` and `AppTakeGrant`. In an automaton whose policy names neither, whoever may deploy it may. Grants are kept with the automaton's records and are in its log of changes.

### Erasing

A move changes a record and its log says so, and retiring an automaton keeps its tables. Two requests take away what somebody put there, for good, and a third says beforehand what the larger one comes to:

- **`POST /automatons/<name>/erase`** takes records by their ids. Nothing stays of one: not its fields, its log, its file, its timers, the keys of its requests, or the messages it still had to send. The automaton's own log says who erased how many of each type, and not which. Only whom the policy names may: `permit role(owner) on automaton erase_records`. The right to deploy does not bring it, as every other change that a policy says nothing of. An id that is not there is passed over, so a request whose answer was lost can be sent again. Whoever follows a type with `$events` is not told of an id that was erased, as it has no number any more. Who follows that record alone is told a 404. A move that first ends who may read the record is told as `gone`. What other records say of it stays theirs, and a message to it fails as one to a record that never was.
- **`GET /tenants/<tenant>`** says what the next one would take, to whoever may do it: how many `records` and `files` each automaton of the tenant holds. One that cannot be read has neither number.
- **`DELETE /tenants/<tenant>`** is for whoever looks after the install, and never for `system`. The automatons go with their records, files, keys, grants, webhooks, versions and pages, retired ones too, and so do the issuers that are bound to the tenant. Their sockets and streams end, and what they still had to send is not sent. Each name is free after it, for an automaton that starts at version 1. A tenant that is not there has nothing to drop, which is no error, so this can be sent again too. What an automaton of `system` keeps about the tenant is its own to erase.

In Postgres a tenant goes in one transaction. In SQLite its automatons are retired first, then their files go, and then the registry forgets them, so a node that stopped in between leaves a tenant that answers 410 and can be dropped again. Another node of the same directory lets go of the files within a second, and a move that it makes in that second is lost with them. SQLite writes over the pages of an erased record as it needs them, so its bytes can be in the file until then.

### Keys

`--vault-file <path>` or `TEMPER_VAULT_FILE` names a file of `KEY=VALUE` lines. It has to be a file that only its owner can read (mode 600), or the node does not start. `--vault-key` gives one key on the command line and wins over the file.

Whoever may deploy an automaton may give it keys while it runs, at `/tenants/<tenant>/automatons/<name>/vault/<key>`. Such a key is that automaton's alone, goes before one of the same name that the node was started with, and is used from the next call, hook or notice on by every node. `x-temper-vault-version` is the version the writer saw, and 0 if there is none. Deleting a key counts as a version too, and also ends the use of the node's own key of that name in this automaton. A caller who may not write is told that, before anything else that is wrong.

**A key that says what it is for.** A key written with `x-temper-vault-for` is pinned: the header names what may use it, with commas between. `https://host` or `https://host:port` is every egress that the automaton's source says goes there (what `--egress-override` says does not count), and with `#<hash>` after it only one that is signed by the module of that `source_hash`. `ingress:<name>#<hash>` is that ingress checked by that module; the hash is needed because the module reads the key and says what the move is given. For a module that another automaton lends, `<automaton>.<module>` stands there in place of a hash, and a new version of it needs no new key. `webhooks` is signing what webhooks send. For anything else the key is as good as not there, in every version. A next version whose egress or ingress would use a pinned key for something else is refused with 422 before it is deployed. The pin is sealed together with the key, so nobody changes the one without giving the other, and the list of keys shows it as `for`. A key written without the header is not pinned and is used as before. An agent writes or takes away no key unless the automaton's policy names `write_vault_key`, whatever its person may do.

**A key that is sealed before it is sent.** Whatever passes a request on (a proxy that ends TLS, the gateway) can read a key that is sent as it is. A browser or a script can seal it to the node first: `seal_to` in the list of keys is the public key, and the body is then the sealed text, with `Content-Type: application/vnd.temper.sealed`. It is sealed for `<tenant>/<name>/<key>#<the version it makes> for <x-temper-vault-for>`, so nobody on the way can put it elsewhere, send it to another address or send it again later. 400 `bad_seal` says that it doesn't open so.

The scheme is X-Wing (ML-KEM-768 and X25519 together, `MLKEM768-X25519` in WebCrypto and `ml_kem768_x25519` in `@noble/post-quantum`) for a secret that is the AES-256-GCM key of the text, with a nonce of zeros, as each text has a key of its own, and what it is for as the additional data. The sealed text is `<1120 bytes from X-Wing><text and tag>` in base64url without padding. In Blood it is `pkg/sealing`, which another program can use as well. Its ML-KEM is the C of [mlkem-native](pkg/sealing/mlkem/README.md), linked into the node. The node's half is made from `TEMPER_VAULT_MASTER_KEY`, so every node opens what was sealed for one.

**A request with a key that its sender never has.** `POST /tenants/<tenant>/automatons/<name>/send` sends its body (at most 32 MiB) on, to where `x-temper-send` says: `{"url","method","headers","fill_body","tenant"}`, of which only `url` has to be there. `{{<key>}}` in a header's value is that key, and with `fill_body` it is one in the body too, written as its `Content-Type` (a form or JSON) needs it. The key has to be pinned to the address's origin. One that is not, or is not there, is a 422 `no_such_key`, and nothing is sent. The caller needs `use_vault_key` in the policy, and an agent needs a rule that names it. Private addresses and `http://` are only for what `--outbound-allow` lists (403 `address_not_allowed`), for the automaton's own tenant, or for `tenant` where a `system` automaton sends for another. What comes back has the status, the headers and the bytes of whoever answered, as they come, with `x-temper-sent: true`. A refusal by the node has no such header, and neither has the 502 `not_reached`, or the 503 `no_room` with a `Retry-After` when the node or the tenant has as many requests under way as it may. An answer that breaks off lacks its last chunk, and a caller who hangs up ends the request. This is for a caller that has a long or streamed answer to read, such as a model's. An egress is still what a move uses.

These keys are in the database sealed with AES-256-GCM, under `TEMPER_VAULT_MASTER_KEY` (64 hex digits, the same for every node). Without it a node makes one up when it starts, says so, and nobody can open the keys once it has stopped. A key that can't be opened is not used, and the node says which one it was.

### Hooks

`<route>` is the ingress's name, or its path without the first slash. Its `verifier` checks the request with the ingress's secrets, before anything reads the body, and its `inputs_json` is what the move takes its inputs from. A request it does not believe is a 401, and so is one to a route whose key this node lacks. A request that is signed and whose body is no JSON object is one too, unless the module reads it. A module that fails is a 502. One that is too slow, or has no runner to run it, is a 503.

A verifier may answer the sender itself, in JSON or plain text with a 2xx or 4xx: a challenge that a service sends first, or the answer that a service shows its user. Such a request that makes no move is `answered`.

Without a runner the node checks by itself. It takes `X-Temper-Signature: sha256=<hex>`, or `X-Signature-256: sha256=<hex>` with the HMAC-SHA256 of the body alone, as GitHub signs it. Any of the route's keys will do.

The record is the body's `id`, or else the `X-Event-Id` header. With that header the same event is done once. The caller is `CallerHook`, so the policy has to permit the move.

A sender is known by the signature alone. A token in the request opens nothing, whatever it is for, and a wrong one keeps nobody out: it is one more header, which the `verifier` may read. A sender that is believed is told `{"ok","outcome","route","record","id","move"}` with the outcome `done`, or `repeated` for an event that was done before, and none of the record's fields. A request that none of an ingress's moves is for is `ignored`. A move that is refused is told as to any caller, so many services will send it again later.

`GET /automatons/<name>/hooks` shows the last 20 deliveries to each route that were believed and the last 20 that were not, the newest first: `{"at_ms","status","outcome","why","event","record","id","move"}`, with `failed` for one whose move was refused and `refused` for one that was not believed. They are in the memory of the node that got them, and end with it.

The gateway passes a `POST` or a `GET` to that path on with no sign-in, and with the headers that the sender chose. Cookies, and what a proxy in front of the gateway says of who is there, are left out. Nothing else under an automaton's path is there without a token.

### Files

A file is at most 8 MiB, and is kept in the automaton's own table `__blobs`. The record's field holds its SHA-256, and is shown as `{"hash","size"}`. `limits: [BlobSizeLimit({ record, field, bytes })]` in the automaton allows less, and a longer file is a 413. A `PUT` with `Repr-Digest: sha-256=:<base64>:` is a 400 if the bytes are others, and nothing is kept of it. The answer to a `GET` has the same header. Its `ETag` is the record's position. A record keeps the bytes of the one file its field names: the file before it is forgotten when another is put there, and the last one when a move leaves an `Option[Blob]` field empty. An automaton that is rewound to before that has the name of a file that is gone. A record type with no `Blob` field, or with more than one, has no such path.

A page or a script can send a file without a token. `POST .../$value` gives a caller an `upload_path`, the `headers` to `PUT` the bytes there with, and `most_bytes`. That address is for this one file of this one record, in the caller's name and under one key, and ends after five minutes. With the `origin` of a page, a browser may send it from there and from nowhere else. `input` is what else the move takes. Whether the caller may make the move is asked when the file comes. The address is sealed with `TEMPER_VAULT_MASTER_KEY`, so every node has to have the same one.

### Webhooks

Whoever may deploy the automaton may name an address. `secret_key` is the name of a key in the node's vault, not the key, and `records` is every type if it is left out. For each move the address gets a `POST` with the move and what the one who named it may read of the record, `X-Temper-Event-Id`, and `X-Temper-Signature: sha256=<hex>`, the HMAC-SHA256 of the body.

Any 2xx is an answer. Otherwise it is sent again after a second, then after twice as long each time and an hour at most, and is given up after a day. An address can get the same event twice, and knows it by its `event_id`.

A notice is saved with its move and leaves after the commit, so it is sent although the node that made the move is gone.

### The stream

Each move is `event: move` with `data: {"app","record","id","move","status","seq"}`. A watcher hears only of records they may read something of, and `status` is null if they may not read that. Moves of this node come at once. So do those of other nodes in Postgres, and in SQLite they come within half a second. Every move comes, also when several are quick. The stream ends when the token it came with does, and when the automaton is retired. It does not say what was missed while nobody was connected: read the list again after connecting.

### The WebSocket

A browser opens `ws://<node>/tenants/<tenant>/automatons/<name>/ws?token=<jwt>`, because a script can set no headers on a WebSocket. Any other client may send the token as `Authorization: Bearer <jwt>`. Who may open one is who may watch the stream, and on a node that checks tokens it also takes a token: without one it is a 401, with a bad one a 401, and a 403 for a caller who may read nothing. All of these come before the upgrade. A proxy's log may keep a query, so tokens for it should be short.

Each message is one JSON object, by its `type`:

- `HELLO` comes first, with `app`, `version`, `bundle_hash`, `surface_version` and `pages`, the named pages as `[{"name","version"}]`, as they are then.
- `RECORD` is a move: `app`, `record`, `id`, `move`, `status`, `seq`, `at` in milliseconds, and `fields` as the move left them, only those the caller may read.
- `EVOLVED` has what `HELLO` has, when the automaton has another version or another page, or a named page is put there or taken away. A named page whose version is not what it was has changed, and one that is not in `pages` is gone. The socket stays open. A caller whom the new version lets read nothing gets a close instead.
- `PONG` answers `{"type":"PING"}`, and `ERROR` answers anything else. Moves are made with a POST.

A socket is pinged every 15 seconds and is cut off once it has said nothing for 45. A message may have 16 KiB. The close code is 1008 when the token has ended or the caller may not read any more, 4410 when the automaton is retired, and 1013 when the client should come again. As with the stream, what was missed while nobody was connected is not said.

### The gateway's sockets

A browser opens `ws://<gateway>/tenants/<tenant>/apps/<name>/ws/<Record>/<id>?token=<jwt>`, or `/apps/<name>/ws/...` for a name that an `--app` gives, with a token that the gateway signed (any other client may send it as `Authorization: Bearer <jwt>`, which keeps it out of a proxy's log), and follows that record and up to 31 more of the automaton that it names with `{"type":"SUBSCRIBE","record","id"}`. The gateway holds no rights of its own in this: it shows a socket a record once a read with the socket's own token has, and Temper makes each `MOVE` as the socket's caller.

- A record's moves come as `SNAPSHOT`. Temper judges each of them for the socket's own caller, on one stream for all that the socket follows (`$events` with the socket's token), so each is sent what its caller may read then. What the gateway's reader (`--reader-subject`) may read is for the rules that its flags give it, and is sent to nobody. A socket whose caller has no such record is sent a snapshot of none, and nothing of it until there is one for them. One that was shown a record which is there for its caller no more is sent a `SNAPSHOT` with no data and the reason `gone`, and the record again if it comes back. One who may read it no more is sent an `ERROR` with Temper's refusal and hears no more of it. Either comes as soon as it is so, also where the record itself has not moved.
- Two messages pass between those who have a record open, and nothing keeps them. Both have a `channel`, any name of up to 32 bytes, and `data`, any JSON, and go to every other socket that was shown the record, with `from` for the sender's subject. Who may read the record hears them and may send them, so a record that two may read is a line between those two.
  - `{"type":"EPHEMERAL","channel","data"}` is for where something is now: up to 2 KiB, and of what comes within 40 ms on a channel only the last goes on.
  - `{"type":"STREAM","channel","data"}` is for what has to be whole, such as what a program writes: up to 64 KiB, each one passed on at once and in order. A socket that does not read them as fast as they come is closed with 4408 and has missed something. A sender whose socket has not been shown the record gets an `ERROR`. One who opens the record later is not sent what went before, so whoever needs that asks the other side for it.
- `{"type":"SUBSCRIBE","set":"<Record>","after":<n>}` follows a type of record, up to 32 of them. `after` may be left out. The answer is `{"type":"CHANGES","set","after","rows","gone"}`, at once and then whenever some record of the type has changed: `rows` and `gone` are what `tdata/$events` lists for the socket's caller, each row as Temper writes it, and `after` is what to send after connecting again. `{"type":"UNSUBSCRIBE","set"}` ends it.
- A socket is closed with 1008 when its token ends, whatever it follows. The browser comes again with a new token and `lastPosition`. It is closed so, after an `ERROR` that says why, as soon as the record behind its token stands behind it no more, or the automaton is there for its caller no more, or not for people off its lists. A refusal of one record or one move closes nothing.

## How it holds together

- A move is one transaction. It locks the record's row, checks the move, and writes the row, the event, the timers, the effects and the `req_id`. The answer leaves after the commit. Two nodes that move one record wait for each other in the database, so no node owns a record and any node can answer.
- Outbound egress calls, messages to other records and intents are saved with the move that asks for them. They leave after the commit, and what the answer does is a move too. A node takes a due timer or an effect for itself in the database (`FOR UPDATE SKIP LOCKED` in Postgres), so no two nodes do the same one. If the node dies its claim runs out, and another node takes it over. From then on only what that one makes of it counts.
- Who listens to an automaton is kept in its own tables, not in its source. Each move reads it in its transaction and writes what each listener is told beside its other effects, so a subscription counts from the first move after it is written there. A node writes it when a listener is deployed or retired, and tries again until it is written.
- The registry holds each automaton's version, its Blood source text and whether it is retired. Each request asks it, so a version deployed on one node is the one every node answers with. A node that still had the version before finds out inside its transaction and starts again.
- What was proved of an automaton is kept beside its source in the registry (`admitted_json`). Another node checks that the source is the one that was proved, and its policy and types, and does not take the walk again. A row from before that has it proved once more, by the first node that needs it.
- Admission and building modules run on workers, two of a tenant at a time, and the node answers other requests meanwhile. A client that hangs up before its automaton is judged gets nothing deployed.
- Every record type counts its changes, and a record keeps the number of its last one. A move takes the next number at the end of its transaction and holds the count until it commits, so nobody is told of a number before the ones below it are there to be read.
- Every version that was admitted stays in the registry with its source. Grants and sealed keys are in the automaton's own tables, and what is asked about a caller or a key reads them each time.
- A new version changes the tables with `ALTER TABLE` in the transaction that deploys it. What it says had another name is renamed there, with the moves, statuses and types of record in the log. An event's hash stays as it was, so the database keeps which names went and after which event, and the log is checked by the names each event was written with.
- Retiring marks the automaton in the registry. Its tables and its source stay, and the name is not used again, unless its [tenant is dropped](#erasing).
- A read may wait for a record to come to a position, with `x-temper-min-position`. A move on this node wakes it at once.
- In Postgres each move tells the other nodes with `pg_notify('temper_events', '<tenant>/<name>:<record>:<id>:<seq>')` in its own transaction, and each deploy and each page with `temper_evolved`. A node listens on one more connection. What waits for a word also looks for itself once a second, in case one was lost. While a node can't listen, and in SQLite, it asks every 25 ms for a read that waits and every 500 ms for a stream.

### Under faults

`pkg/serve/dst_tests.blood` runs two or three whole nodes in one process, in simulated time. Their clock, network, poller and random bytes are handlers of Blood's effects, and the rest is the code that serves requests, Postgres client included. From a seed it kills nodes, cuts and stalls connections, has transactions fail, sets clocks wrong, loses notifications and deploys versions meanwhile. The two automatons write to each other and listen to each other's moves. A second account of what each transaction may do checks every one that is kept, and at the end everything asked for has to be done.

```sh
# 160 seeds in a minute and a half, and what they reached. Without the variable it is 10
TEMPER_DST_SEEDS=160 blood test pkg/serve -k "for every seed of the sweep" --release --show-output --timeout 900
# One seed, with its story if it fails
blood test pkg/serve -k "every promise holds under faults" --release --seed 12
# Take checks out of the store one by one, and see that a seed notices
node pkg/serve/dst_mutations.mjs --seeds 300
```

The server is a model of Postgres at READ COMMITTED, kept in SQLite, and not Postgres. The outbound HTTP egress calls, the connection that listens for notifications, TLS, webhooks and modules are not simulated. A seed means another run once the code has changed.

## Measured

On an Apple laptop, 25 December 2026, release build. These are single runs, not a benchmark.

| What | Result |
| --- | --- |
| Admission of `watchloop.blood` | 564 states, 1,488 transitions, 3.0 to 3.4 ms |
| Admission of `bloody_temper.blood` | 471 states and 18,354 transitions over two records, 40 ms |
| Admission of `dispatch_queue.blood` | 1,810 states, 6,531 transitions, 42 ms |
| Admission of an automaton of 3 record types, 12 statuses and 25 moves in the largest, with 14 invariants and 6 step rules | 2,656 states, 30,575 transitions, 0.64 to 0.78 s. Bounded: it stops at 60,000 tries |
| Version 2 of `watchloop` in the demo | 1,128 states, 3,672 transitions, 5.5 to 19 ms |
| `kill -9` to the other node's call to the target | about 5 s. The timer was itself due 5 s after the last check |
| The whole demo | 31 s |
| A hook checked by a WebAssembly module | 33 ms with a runner that stays up, 84 ms with a process for each run |
| Admission of `counter.blood` and of `order.blood` | 0.2 ms and 1.9 ms |
| `admit --smt` of `watchloop.blood`, 3 rules on 9 moves each, median of 15 | 447 ms with proofs that are checked, 92 ms when `unsat` was believed |
| Admission of an automaton of 18 record types and 4,019 lines | 8.0 to 8.7 s. Bounded for the larger records |
| Deploying an automaton with one small Blood module | 0.5 to 1.1 s, nearly all of it the compiler. Other requests took 3 to 30 ms meanwhile |
| The same automaton's first answer from another node, which reads what was proved | A node with it and two more starts in 0.15 to 0.22 s. With nothing written down that takes 8.3 to 8.7 s |
| Moves and reads of another automaton on the same node while that one is judged | median 0.86 and 0.59 ms, at most 62 ms |
| A read that waits on one node for a move on another, in Postgres | 1.1 and 2.1 ms after the mover has its answer in two runs of 200, at most 11 ms |
| New records of one type, 16 clients on two nodes, in Postgres | 2,500 and 4,000 moves a second in two runs of 1,600. It was 5,200 before changes were counted |
| All packages | 554 tests pass, 0 lint findings, no `unsafe` |

How long one request takes over HTTP, for a `GameRoom` of the Castle Siege automaton, in milliseconds as median / 95th percentile. Each row is 100 to 1,000 requests of one run. Other runs of the same rows came out up to three times faster or slower, but for the moves in SQLite.

| What | SQLite | Postgres 16 on the same machine | Postgres with `fsync_writethrough` |
| --- | --- | --- | --- |
| Read a record at rest | 0.27 / 0.64 | 0.35 / 0.38 | 0.42 |
| Move | 21.6 / 27.5 | 0.71 / 0.94 | 6.00 / 7.26 |
| Read right after a move | 1.36 / 1.99 | 0.40 / 0.43 | 0.87 |
| Read while another client moves | 20.9 / 45.6 | 0.96 / 1.21 | 9.64 / 11.69 |
| List | 0.38 / 0.76 | 0.30 / 0.34 | |

A list of 50 of 100,000 pages with their count, in SQLite on a Linux machine, median of 40: 5 ms for a caller who reads all of them, 30 ms where the policy looks for the caller in a set on each page, and 16 ms where it asks the page's topic with `holds`. One page is read in 0.4 ms in each case. Sharing a topic of 1,000 pages takes 12 ms, and one of none 3.5 ms.

The disk sets the pace of a move. A real flush of this drive takes about 4 ms, and a move in SQLite takes several. Postgres on macOS does not flush the drive's own cache unless it is told to with `wal_sync_method = fsync_writethrough`, so its 0.71 ms would not all survive a power cut and the last column would.

## Limits

- **Without `TEMPER_JWT_SECRET` or `TEMPER_JWT_ES256_PUBLIC_KEY` nobody is authenticated.** The caller headers are believed, so the node needs something in front that sets them. Nodes listen on 127.0.0.1 unless `--bind` says otherwise.
- `GET /health`, the sheet and `openapi.json` ask for no caller, unless the automaton is private. They show the types, the policy and the names of keys, and no record. The page at `/` names its caller in headers, so where tokens are asked for it shows no record either.
- Unless `--creators` says who may, any valid token whose `only_automatons` names no others can deploy a new automaton. Whoever can check an HS256 token can make one, which is not so for ES256. A token can't be taken back before its `exp`.
- `only_automatons` is as good as whoever signs tokens. It is not read from the `X-Caller-*` headers, so a node that believes those holds nobody to anything. It does not hide an automaton: one that is for everyone is still shown to whoever comes without the token.
- `X-Event-Id` is not signed. Someone who holds a signed request can send it again under another event id, so a hook's move should be one that does no harm twice, or take its `id` from the body.
- Tenants share the node: its overrides, the keys it was started with and its workers.
- A database from before automatons had tenants in their names is not read. The node says so when it starts, and the automatons have to be deployed again.
- **A node does one thing at a time.** It talks to its database on the thread that serves requests, so a slow query holds up every request of that node. More nodes on one Postgres share the work.
- A statement in Postgres is given up after `--pg-timeout-ms`, 5 seconds if it is not given, and the request is a 503. A server that has vanished without closing its connection is given up a second later. Until then that node answers nobody.
- Postgres commits transactions that notify one after the other, so the moves of all automatons in one database queue for a moment at their commit.
- Whoever can write to the registry's table can write down a proof that nobody made. The source, its policy and its types are still checked.
- Every move of an automaton in SQLite waits for the one before it, whichever records they are on.
- Nodes' clocks should agree. One that is more than 5 seconds behind can make moves that the streams of other nodes miss, and it does timers late.
- A node that can't reach its database when it starts exits. Something has to start it again.
- TLS is 1.3 only, and the server's certificate has to lead to one of the system's roots. A target that speaks only 1.2 can't be called.
- A neighbour of this machine that has a public address is on the public internet for an egress, also where a firewall lets only the neighbourhood in. This machine's own services are not.
- A name is looked up in the node's own loop, without a worker: on Linux the node reads `/etc/hosts` and asks the servers in `/etc/resolv.conf` itself, over UDP, with its `search`, `timeout` and `attempts`. The system is asked instead, on one of the 16 workers that get requests ready and for as long as it takes, for a name without a dot, for one under `.local`, where `resolv.conf` has `ndots` over 1 or `use-vc`, where `nsswitch.conf` has sources of hosts other than files and DNS, and on a Mac.
- Modules run outside the node. `tools/wasm_runner.mjs` gives them no clock, files or network, and needs `node`. A module gets 10 seconds, with the time it waits for its turn, and one that makes calls gets as much more as its slowest egress's `deadline`.
- If a module's `source_hash` is not the start of its file's BLAKE3, it does not run.
- A key given with `--vault-key` can be read in the process list, and one in a vault file can't. Neither is in a log, a record or an answer. If an egress's answer or an ingress's inputs repeat a secret they were given, nothing of them is kept. That finds the secret as it is, and not one that an egress or a module has changed first.
- Proofs cover the sampled callers, times and inputs. A rule that still breaks at run time refuses the move.
- The event hash covers the move, statuses, cause and time. It does not cover the caller or the row, so a change to those alone is not found.
- The SMT proof is made by `admit --smt`, and by a node with `--smt-on-admit`. The node answers other requests while the solver works. The solver is not told of lists, sets or maps. It answers `Unknown` for a rule that reads one, and for a rule that needs a guard on one. It still proves the rules on numbers and times of the same record.
- Carcara can't check what cvc5 1.5.0 says of some things, and a rule that needs them is not proved: that a text's length is never below zero, and the order of texts. A node gives a certificate's digest and keeps no proofs.
- Numbers are tried as the automaton's conditions name them and next to them, and texts as long as they ask, up to 4,096 characters. A guard that works out a number first, as in `cents / 100 >= 5`, may let none of them through.
- The walk tries small collections as inputs: none, one item and two. A record type with many inputs or states is walked in part, and the sheet then says `Bounded`: its rules held on what was reached, which is no proof for the rest.
- An egress may be called more than once for one effect, with the same `Idempotency-Key` each time if it is `idempotent`. An egress with `at_most_once` is not called again: the outcome is unknown.
- An answer that comes late can be taken by a later check that waits for the same move. The automaton has to tell them apart if that matters.
- A move that came about through 8 subscriptions, one after another, is told to nobody, and the node's log says so. Automatons may listen to each other, and this is what ends it. Where one transaction tells several, the second counts as one subscription further on, the next two as two, the next four as three, and so on, so that many subscriptions both ways come to rest too. Messages to another automaton carry the count on and do not add to it.
- A record type has at most 16 subscriptions, from all automatons together. Deploying one more is a 409 `too_many_subscriptions`.
- A subscription without `id` to records whose ids hold a `~` can make no record of that id. `openapi.json` does not show subscriptions, and no route lists who listens to an automaton: the listener's sheet does, under "Listens to other automatons".
- A new version of an automaton is checked against those that listen to it. Where it is deployed all the same with `break_imports`, a field they take that it no longer has is left out of what they are told, and a move that needs it is refused.
- Events and `req_id`s are kept for ever, and reading a log reads all of it.
- Files go through the serving thread too, which is why they are small.
- **Going back to an older version hides the fields that it does not have.** What records hold in them stays in the database, in a column named `<field>~<version>`, but nothing reads it: going forward again gives those fields their initial value and not the old one. It is judged like any new version: if one since then added a status or a type of record, or changed a field's type, it is a 422. So it is if one since then renamed something: send the old source with `@temper.was` for the names there are now instead.
- What automatons import from each other is judged when one of them is deployed, against the registry as it is then. Two that are deployed at the same moment do not see each other, and neither does `temper-blood admit`, which has no registry. A message that does not fit is still refused when it comes, and goes to the sender's `failed` move.
- Moves of one record type in Postgres wait for each other from the count of changes to the commit, also on different records.
- Changing `TEMPER_VAULT_MASTER_KEY` leaves the keys that were sealed before unusable. They have to be written again.
- An automaton's own keys are sealed for its name and their version. Someone who can write to the database can put an older row back whole, version and all.
- A webhook goes on with the roles its owner's token had when they named it, and with their grants and lists as they are. One named under a token that a record stands behind hears no more once that record names its person no longer. Delete it when they lose them. It may name a private address, as an egress may.
- What a module gives is checked when it runs. One that is written for the envelope is not checked against its contract when it is deployed. Tests in a module's source are not run.
- `--module-runner-url` builds and keeps modules only with the `--wasm-dir` that its runner has.
- Anyone may `GET` a surface and a named page, and the list of them, unless the automaton is private. A page that is not for everyone should not hold what is private, and read it from the records instead. Privacy is the whole automaton's: it has no page for everyone, and an automaton for everyone has no page for some.
- **A private automaton's name can still be found out.** Deploying an automaton or a copy under a name that is taken is a 409, whoever has the name. A hook whose module fails or is too slow says so to anyone, with a 502 or 503. An answer about a private automaton takes a read of the grants longer than one about none. An automaton that was made for a tenant and has no version yet is not private yet.
- A private automaton that is retired is a 404 and no 410 to everyone but whoever runs the node and whoever made it, because it has no policy left to ask. A stream that was open stays open until its token ends, also for a caller whom a new version lets read nothing, and tells them nothing.
- If a private automaton's source or grants can't be read, its callers get the 404 too, and no 503.
- The gateway passes on `GET` and `POST`, `DELETE` where Temper takes it, and a `PUT` to a record's `$value` under `tdata`. That, and an automaton with its modules, may be 8 MiB. Every other body is 1 MiB at most.
- `POST /auth/token {"tenant","app"}` gives whoever is signed in a token for that automaton. With `"read_only": true` it makes no moves, and then `app` may be left out, for all the automatons of the tenant: a search of them at `GET /api/tenants/<tenant>/search` takes one. With `--app-roles-from system/<name>/<Record>=<members field>` somebody who is in no tenant gets one too, for an automaton whose `<Record>` `<tenant>.<automaton>` names them, and for nothing else there.
- `POST /tenants/<tenant>/apps/<name>/auth/guest` gives somebody who is not signed in a token under a name made up for them, or with `{"previous"}` the name that their last token had. It says `"guest": true` and is for that automaton alone. Nobody gets one for an automaton that Temper has not for guests, or that is not there: that is a 404.
- `POST /auth/renew` gives an agent its next key while the key's record names its person and the person still has a role in the tenant. It says the role they have now, and drops an `agent_kind` that `--agent-key-kinds` names no more.
- A search reads every record of the types it looks into, so it takes longer the more there are, and the node does nothing else until it ends. The first automaton is always searched whole. It compares ASCII letters whatever their case, and others as they are written.
- `/auth/key` with `"as_code": true` gives a code in place of the key, good once and for ten minutes at `POST /auth/redeem {"code"}`. The gateway keeps those in memory, so one that is started again has forgotten them.
- The `apps` of `/auth/key` and `/auth/agent` are automatons of the key's tenant by name, or `system/<name>` for one that the install has for everyone. There the agent holds none of its person's roles in the tenant: it may do what that automaton's own policy lets this person's agents do. Another tenant's can't be named.
- A key from the gateway's `/auth/key` says what kind of agent it is for (`agent_kind`) only if `--agent-key-kinds` names that kind. A policy may let a kind of agent do what its person may not, so it is not taken on the person's word.
- A page is at most 8 MiB, or 1 MiB through the gateway, and an automaton has 16 named pages at most. A named page's version goes up each time it is put there, but not by one: the automaton's named pages count together, so that no page has one number twice, also not one that was taken away and came back.
