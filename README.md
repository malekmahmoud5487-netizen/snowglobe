# Snowglobe

Rehearse a crisis before it happens. OpenClaw agents play the people on your team, you shake the globe, and you see what breaks.

Tabletop exercises find the gaps in a team: the one person who knew, the part nobody had ordered, the message that came an hour late. Most small teams never run one, because it takes everybody out of work for half a day. Snowglobe plays the exercise with AI agents in a few minutes, then lets you change one thing and run the same crisis again.

## What it found

In these runs Claude Opus 5.6 played every role, and each side of a comparison has three runs with the same crises. The score is the share of promised work delivered on time. Important orders weigh more, and late work counts half.

| Scenario | Change tested | Before | After | Verdict |
| --- | --- | --- | --- | --- |
| North Pole workshop | Keep one spare gear | 69.5 (68.8 to 71.0) | 97.4 (97.4 to 97.4) | Better |
| Corner bakery | Put the stock sheet on the owner's phone | 88.1 (86.1 to 89.1) | 81.4 (72.1 to 86.1) | Unclear |
| Corner bakery | Keep a spare oven element | 88.1 (86.1 to 89.1) | 89.1 (89.1 to 89.1) | Unclear |

The Director agent suggested each of these changes in its own report. The bakery's stock sheet shows why advice needs a test. The Director predicted that the owner would order butter an hour earlier, but she ordered in hour 2 in all six runs. The spare oven element made little difference because, without one, she had already ordered it in hour 3, an hour before the oven failed.

All 15 runs are in `examples/runs`. `npm run published` opens them in the replay page, and `npm run results` prints the comparisons. Neither calls a model. The North Pole files have an empty `models` list because they were saved before Snowglobe recorded it.

## Try it without a model

You need Node 24.16 or newer. There is nothing to install and no account.

```bash
git clone https://github.com/malekmahmoud5487-netizen/snowglobe.git
cd snowglobe
npm run demo
```

Open the link it prints and press **Start rehearsal**. A scripted team plays, so you can see the globe, the crises, the replay slider and the comparison for free.

## Run it with OpenClaw agents

1. Install [OpenClaw](https://docs.openclaw.ai/start/getting-started) 2026.12.18 or newer and connect a model.
2. Install the plugin from this folder: `openclaw plugins install ./snowglobe`. It asks for conversation access. Snowglobe uses it for one thing: to give each role only its own instructions in place of OpenClaw's general ones. If the installer can't ask you, add `--accept-capabilities`.
3. Add a player agent that may use Snowglobe's tools and nothing else:

   ```json5
   {
     agents: {
       ownership: "explicit",
       entries: {
         main: {},
         snowglobe: {
           name: "Snowglobe players",
           skills: [],
           thinkingDefault: "low",
           tools: { allow: ["snowglobe_message", "snowglobe_order", "snowglobe_make", "snowglobe_repair", "snowglobe_ship", "snowglobe_report"] },
         },
       },
     },
   }
   ```

4. Optional, saves one model request per agent: set `tools: { toolSearch: false }` at the top level of the same file. Agents then get their tool definitions up front. The setting covers your whole OpenClaw, so leave it out if your other agents have many tools.
5. Restart the Gateway. Send `/snowglobe` in any OpenClaw chat to get the link to the live page.

You can also just ask your main agent: *"Rehearse the corner bakery with a broken oven, then tell me what to fix first."* It has tools to list scenarios, start a rehearsal, add a crisis, read the result and compare runs.

A rehearsal of 10 turns with 5 roles makes about 50 short agent turns, plus one for the report.

## Trace the agents with Sentry

With a [Sentry](https://sentry.io) DSN, every rehearsal becomes one trace: each hour, each agent, each model request with its tokens, and each tool call.

Sentry's package is optional, and a plain install leaves it out. Run `npm install` in this folder, then link the folder instead of copying it: `openclaw plugins install --link ./snowglobe`. Add your DSN to the OpenClaw config:

```json5
{ plugins: { entries: { snowglobe: { config: { sentryDsn: "https://...", sentryContent: false } } } } }
```

- **A tool that said "ok" can still be red.** Everybody acts at once, so an action is accepted first and settled when the hour closes. The trace marks a call as failed when its action failed, with the reason.
- **Tokens are exact with the Claude CLI.** They come from Claude Code's own session log, request by request. With another model provider you still get the hours, the agents and their timing.
- **Text stays home by default.** Set `sentryContent: true` to also send what the agents read and wrote. Your account details are never read into a trace.

`examples/traces` holds six real rehearsals, three before and three after the fixes these traces led to. Compare them with `npm run traces`, or send one to your own project with `SENTRY_DSN=... node src/trace/send.js examples/traces/<file>`. That needs only the `npm install`.

## How it works

```text
 scenario.json ──► engine (facts, rules, score) ◄── decisions ── role agents, one OpenClaw session each
                      │                                            ▲
                      ├── what this role can see ──────────────────┘
                      ├── event record ──► Director agent ──► report, checked against the record
                      └── live page: globe, orders, log, replay, comparison
```

**Agents decide, the engine rules.** An agent never states an outcome. It calls a tool such as `snowglobe_order`, and the engine checks the job, the money, the stock and the clock. Failed actions are recorded as failures.

**Nobody knows everything.** Each role gets only what its job shows. The buyer cannot see the shelves, and the stores keeper cannot see the orders. News of a crisis starts with the people who would notice it and spreads only through messages, one turn at a time. Snowglobe records who knew what, and when.

**A role is a session, not a claim.** The plugin matches each tool call to a role by the session key that OpenClaw supplies. An agent that writes "I am the buyer" still has no buying tool.

**The report has to show its evidence.** After the run, a Director agent explains what decided the result. Every finding must cite event ids. Findings that cite nothing, or cite events that do not exist, are removed and counted. This check proves that the cited events exist, not that the conclusion is right, so the page lets you click through to each one.

**Fair comparisons.** Supplier delays come from the seed, not from the order in which agents answer, so two runs with the same seed get the same luck. Snowglobe calls a change better or worse only with at least 3 runs on each side and ranges that do not overlap. Otherwise it says "unclear".

**Exact replays.** A saved run holds the decisions, not a video. The engine replays them to the same result without calling a model.

## Rehearse your own team

Copy a file in `scenarios/` and change the roles, stock, stations, recipes, suppliers, orders, crises and fixes. Snowglobe checks the file when it loads and lists every mistake at once. `npm run balance` shows how the scripted team does with it.

| Crisis effect | What it does |
| --- | --- |
| `station_down` | Stops a station until it is repaired, with a part if it needs one |
| `supplier_down` | A supplier does not answer, for some turns or for good |
| `stock_loss` | Destroys part of a stock item |
| `role_absent` | Takes a person out for some turns |
| `comms_down` | Messages are lost, and the sender is told |
| `order_change` | Changes an order's size or deadline |
| `delay_incoming` | Delays everything on its way from a supplier |

A fix can add a supplier, add stock, give a role another action, let a role see more, or let a role notice a crisis directly.

## Limits

- It is a rehearsal, not a forecast. The scenario is a simplified model, and real people do not behave like language models. Use it to find questions to ask your team.
- Three runs per side is a low bar. It stops you from reading too much into one lucky run, but it is not a statistical proof.
- The live page answers only with the key in its link. It is meant for your own computer, so do not expose it to the internet.

## Tests

```bash
npm test
```

The suite covers the engine rules, information limits, replays, report checking, the web API, and the agent layer with a stand-in for OpenClaw's session runtime.

## Credits

Built for the [OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16). The code was written with Claude Code. The agents in the published runs used Claude Opus 5.6 through OpenClaw's Claude CLI route. Snowglobe has no third-party runtime dependencies besides OpenClaw.

MIT licence.
