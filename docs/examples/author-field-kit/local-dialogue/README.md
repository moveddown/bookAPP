# Try a local writing model with a two-sentence scene

Can your model turn narration into dialogue and still remember who has the ticket? Try the same scene twice before you entrust it with a chapter. The exercise works in English or Chinese.

## Run the exercise

1. In a practice manuscript, paste the passage for your writing language. In Pagekin, select both sentences and choose **To dialogue** (改成对话). Save the proposed revision somewhere you can compare it with the original.
2. Start again with the original two sentences. Select both sentences, choose **Add annotation** (添加批注), and enter the matching instruction below. Save the annotation and choose **Revise all (1)** (统一修改（1）). Use the same model for both attempts.
3. Read each result aloud. Does someone speak? Did Mara give ticket B17 to Ivo at 8:10? Does Ivo still hold it at the station at 8:40? Underline the words that establish each answer. If an answer is missing or the model begins repeating itself, keep the original until you have edited the passage.

### English passage

> At 8:10, Mara gave ticket B17 to Ivo. At 8:40, Ivo still held B17 at the station.

**Author’s note**

> Rewrite as dialogue. Keep both times, ticket B17, and the direction of the handoff. End with Ivo holding the ticket.

### 中文练习

> 8:10，玛拉把 B17 号车票交给了伊沃。8:40，伊沃仍在车站，手里拿着 B17。

**作者意见**

> 改成对话。保留两个时间、票号 B17 和交票方向，结尾由伊沃持票。

选中两句运行「改成对话」，另取一份原文，选中两句，添加上面的批注并点「统一修改（1）」。分别检查两稿：有没有人物开口？8:10 谁把哪张票交给了谁？8:40 谁还拿着票、人在何处？在稿子里圈出依据，再决定保留哪一句。

## What one local model produced

We ran each combination once on Windows using Pagekin 1.5.5’s release code for the editor actions. Ollama 0.40.19 served Qwen2.5 0.5B Instruct (Q4_K_M) on the same machine. Both actions used temperature 0 and an output limit of 180 tokens. The test called the editor’s prompt builder and model provider directly. No desktop interaction or private manuscript was used.

| Passage | To dialogue | Revise all (one annotation) |
|---|---|---|
| English | Returned both original sentences verbatim. No one spoke. | Also returned the original verbatim. |
| 中文 | 保留两句原文后追加对白，反复写「那么，你为什么还在车站？」「我正在等车」，达到 180 token 上限，在「我正在」处中断。 | 只删去了「仍」字，保留叙述，没有改成对白。 |

All four outputs retained the original handoff. Neither English attempt delivered dialogue. The Chinese dialogue attempt introduced a reason for waiting that the passage never gives. Repeat the exercise with the model you plan to use and compare its actual prose.

**One possible author edit**

> 8:10 — “Take B17, Ivo.” Mara put the ticket in his hand.
>
> 8:40 — “Still got it?” Mara asked at the station. Ivo held up B17. “Right here.”

The final action shows who has the ticket without making Ivo explain why he is waiting.

[Connect Ollama in Pagekin](https://www.orz.md/en/ai-novel-writer/#ollama-setup) · [Check which model receives draft text](https://www.orz.md/en/ai-novel-writer/private-draft-models/) · [中文官网与两章练习稿](https://www.orz.md/ai-novel-writer/#manuscript-import)
