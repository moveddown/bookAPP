**English** | [中文](faq.zh.md)

[← Back to README](../../README_en.md)

# Data, privacy, and FAQ

## Data and privacy

| Data or behavior | Location or destination |
| --- | --- |
| Books, characters, blueprints, drafts, and final chapters | Your book folder and a local SQLite database. |
| Finalized chapters deleted with "Delete manuscript…" | The current book's trash. You can restore them until you delete them permanently. |
| Recovery cards from failed runs | Only in the current book's local database. They never become drafts or final chapters on their own. |
| Imported reference material | Stored in the local book. Material imported on the knowledge-base page gets a local full-text index only and is not sent to an embedding model. When a reference novel is imported for breakdown and imitation, its passages go to the embedding model if one is available (including the default model as a fallback). |
| Local model requests | Sent to the local or LAN inference service you configure. |
| Cloud model requests | Prompts and context go to the provider you choose. |
| Knowledge-base import and search | With an embedding model (including the default model as a fallback), passages from final chapters and from reference novels imported for breakdown and imitation, and search queries, go to that model. Material imported on the knowledge-base page gets a local full-text index only. With a reranking model, queries and the retrieved passages go to the reranking model. Without either, search stays local. |
| Model settings and API keys | Stored in the `ai-novel-writer-data` folder of your app data directory (`%APPDATA%\ai-novel-writer-data` on Windows, `~/Library/Application Support/ai-novel-writer-data` on macOS). Protect your OS account and do not share this folder. |
| App preferences | Stored in the same folder as the model settings. |
| Anonymous usage statistics | Unsent records are kept in `usage-stats.json` in the same folder and sent to `https://stats.orz.md/report`. This address only receives and cannot be viewed or downloaded. |

Earlier versions kept settings in `~/.vela`. The current version copies them to the folder above at startup and leaves the original untouched.

The app does not provide model accounts, cloud generation, or promotional messages. Update checks read public GitHub Releases. The Chinese interface also sends anonymous usage statistics, which you can turn off; see [Does Pagekin collect usage data?](#does-pagekin-collect-usage-data)

## FAQ

### Is Pagekin free?

Yes. It is open source under the GPL-3.0 license. Any cost of calling a cloud model is between you and the model provider. A local model through Ollama needs no provider at all.

### Which AI models can I use to write a novel?

Any model behind an OpenAI-compatible Chat Completions API works, such as DeepSeek, Qwen (through SiliconFlow), Zhipu GLM, OpenAI, and xAI Grok. Google Gemini uses its native protocol, and Zhipu's Anthropic endpoint uses the Anthropic protocol. For local models, use Ollama. Output quality depends on the model you choose. The app makes no promise about model output.

### Where is my data stored? Is it uploaded?

On your own computer: the book folder plus a local SQLite database. Operations that use a model, such as drafting, review, and the breakdown and post-processing after a novel import, send the relevant text, setup, and context to the model service you configured. With an embedding model (including the default model as a fallback), final chapters added to the knowledge base and reference novels imported for breakdown and imitation send their passages to it, and search sends the query. Material imported on the knowledge-base page gets a local full-text index only and is not sent to it. With a reranking model, search sends the query and the retrieved passages to it. To keep private material local, before you import, switch every model the import uses to a local one: the default model, any models under Models by stage, and the retrieval and reranking models. If no retrieval model is set, the default model fills in only if it supports embeddings; otherwise search is local full-text search. WebDAV backup uploads only after you connect WebDAV and start a backup.

### Does Pagekin collect usage data?

Yes, only in the Chinese interface, to learn which features people use. Since 1.5.6, a notice explains this when you open the app, and it appears again at the next launch until you choose. Collection starts only after you select "知道了" (Got it) or turn on the switch yourself under "设置 → 关于与更新 → 匿名使用统计" (Settings → About & updates). Until then, nothing is recorded or sent.

| What is sent | Contents |
| --- | --- |
| Once a week | Which week, the Pagekin version, Windows or macOS, how long statistics have been on, how many days you opened the app that week, how many finalized chapters your longest book has, and whether your models are in the cloud or on your computer. Also a set of yes-or-no values: whether you used single-chapter writing, batch writing, AI on a selection, annotation rewriting, review, revision, knowledge-base search and import, the plot tree, export, reopening a finalized chapter, and cloud backup; whether a book you opened has an architecture, blueprints, imitation, or an imported manuscript; and whether you set up models by stage, prompts, or writing skills. Days, chapters, and durations are sent as ranges, such as 10–49 chapters. |
| New user progress | Only for people with no model and no book yet: turning statistics on, saving the first generation model, the first chapter draft, and the first finalized chapter, each sent once. The first failed connection test sends the kind of failure, such as a credential problem or a timeout. |

It never sends your writing, book titles, chapter titles, character names, prompts, file paths, API keys, model names, or model addresses, and it carries no device ID. Each report has only a one-time random number, used to remove duplicates and discarded once the report is delivered.

Reports go to `https://stats.orz.md/report`. This address only receives. It cannot be viewed or downloaded. Pagekin's receiver does not read or store IP addresses. It runs on Cloudflare, outside mainland China, and Cloudflare keeps its own connection records, including IP addresses, for about 30 days. Raw reports are deleted after 90 days, and only totals are kept.

You can turn it off at any time under "设置 → 关于与更新 → 匿名使用统计" (Settings → About & updates), and "查看内容" (View contents) shows exactly what will be sent next. Turning it off stops recording and sending and deletes what this computer has recorded right away. If another program is using the file and it cannot be deleted, Pagekin tells you and deletes it automatically later. Reports already sent cannot be deleted, because the server cannot tell whose they are. Being offline or a failed send does not affect your writing.

### Can I write offline?

Yes, if every model you use is on your computer or LAN, including the default model, any models under Models by stage, and the retrieval and reranking models. With no retrieval or reranking model, the knowledge base uses local full-text search, which needs no embedding model or network. Update checks, anonymous usage statistics, importing skills from GitHub, WebDAV backup, and cloud models need a network connection.

### How long can a novel be? Will it stay consistent?

You set the total number of chapters, with no fixed limit. For each chapter, AI receives the chapter's blueprint, the related characters, the worldbuilding, summaries of earlier chapters, the full previous chapter, and the threads it should handle, so the whole book never has to fit in one conversation. Character states follow the chapter, and the blueprint AI check compares blueprints with the character timeline. Batch write handles up to 10 chapters per run, and you can keep going run after run.

### Can I edit a finalized chapter? What if I delete the wrong chapter?

Yes. Select "Reopen to edit" on a finalized chapter. When you finalize it again, it replaces the old final, which stays in version history. Finalized chapters deleted with "Delete manuscript…" go to the trash, and you can restore them.

### Can I import a novel I already started and continue it?

Yes. In the library, open "Novel breakdown & imitation", import a .txt, .md, or .epub file, and choose "My manuscript". Your chapters are imported as finals, settings, architecture, characters, and blueprints can be inferred from them, and you continue from the next chapter. [Try both chapter-heading formats with a sample manuscript](../examples/grayglass-import/README.md).

### Does it support writing in English or Japanese?

A book's writing language can be Chinese or English. Japanese writing is not supported yet. The interface is available in Chinese, English, and Japanese, and the Japanese interface is in phase 1.

### Can I import skills, such as one that removes the AI tone?

Yes. On the "Writing skills" settings page, choose a local skill folder or SKILL.md, or enter the skill's GitHub address, review its content, install it, and bind it to a stage such as drafting or revision. Only prompt-only SKILL.md files are supported. No scripts are installed or run.

### Where did the assistant chat go?

The interface introduced in 1.3.0 hides the assistant chat entry for now. It will return separately. Drafting, review, revision, and the rest of the workflow are unaffected.

## Current limits

- A URL and key alone do not guarantee that any third-party API works. Only the four implemented protocols and the presets are supported.
- The writing language is Chinese or English. The Japanese interface translates only the interface frame and error messages.
- The app does not replace your creative judgment, fact checking, or copyright decisions. Review everything AI writes.
- It does not offer online publishing, a reading community, or cloud model accounts.

## DeepSeek Harness plugin (frozen)

The repository also keeps the `@ethanyoq/dsh-ai-novel-writer` `0.1.0` developer preview, a Web plugin for DeepSeek Harness. The plugin is frozen, with no short-term feature work planned. It has less than 10% of the desktop application's capabilities, does not read desktop projects, and does not replace the desktop app. It is published separately on [npm](https://www.npmjs.com/package/@ethanyoq/dsh-ai-novel-writer) under the MIT license. See the [plugin README](../../plugins/dsh-ai-novel-writer/README.md) for installation and use.

If Pagekin helps, star it on [the repository page](https://github.com/EthanYoQ/Pagekin).
