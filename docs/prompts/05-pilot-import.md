# Real pilot and import

[Prompt archive](../PROMPTS.md)

From choosing export filters to fixing currency on a repeat import. Operational data and attachments are omitted.

The [earlier archive](earlier-archive.md) preserves the planning handoff, the first round of follow-ups, and the November 5–9 owner prompts for this period.

## 2026-11-23 · Ask for the next pilot step

Owner → coordinator · Claude Code · prompt

```text
so what i need to do enxt ?
```

## 2026-11-23 · Choose export filters

Owner → coordinator · Claude Code · prompt

```text
give me the filter to put in the export gfile that you need
```

## 2026-11-23 · Check the export workflow

Owner → coordinator · Claude Code · prompt

```text
[screenshot]
i ahvent export the new file [screenshot] hat should i put there?
```

## 2026-11-23 · Identify the export file

Owner → coordinator · Claude Code · editorial redaction

```text
[export filename omitted]
```

## 2026-11-24 · Check remaining pilot work

Owner → coordinator · Claude Code · prompt

```text
what is missing?
```

## 2026-11-24 · Proceed after the browser check

Owner → coordinator · Claude Code · prompt

```text
i id the full brower test everything good. i did the next.js already i thinks so. Lets do the rest
```

## 2026-11-24 · Correct a repeated import without confirmed currency

Owner → coordinator · Claude Code · prompt · Evidence — commit `2c3dfcb`

```text
so iwas uploading them and some of them i forgot to put the currency. So i saw there is no way to update them or remove what can i do
```

## Worker reports and verification

- 2026-11-24 · Project checkpoint · **Repeat import — project checkpoint.** The import changes preserved idempotence and applied later updates and cancellations from the source files. Hosted verification was reported by the owner. Commit `2c3dfcb`.
