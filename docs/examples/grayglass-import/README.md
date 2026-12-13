# Keep chapter breaks when importing a Word manuscript

Both Word files contain the same two chapters of *Grayglass*. One has title-only headings. The other includes chapter numbers in the heading text. Use the plain-text copies to try the import without converting a document first.

| Word file | Converted text | Expected Pagekin 1.5.3 import preview |
| --- | --- | --- |
| [Title-only headings](titles-only.docx) | [titles-only.txt](titles-only.txt) | One chapter named after the text file |
| [Numbered headings](numbered.docx) | [numbered.txt](numbered.txt) | Two chapters in order: *The Ferry Receipt*, then *Locker Nine* |

Download a TXT file using GitHub's **Download raw file** button. Open the manuscript import preview in a practice book and check the chapter titles before confirming. To repeat the conversion yourself, save a copy of the Word file as UTF-8 plain text. Pagekin reads the TXT file.

[Full import test and conversion instructions](https://github.com/EthanYoQ/Pagekin/discussions/997) · [Follow the Grayglass writing demo](https://www.orz.md/en/ai-novel-writer/watch/grayglass/)

### Compare your preview

With title-only headings, the preview names the single chapter after the file.

![Pagekin 1.5.3 manuscript preview showing one chapter named titles-only](titles-only.png)

With numbered headings, the same story text appears as two chapters. Check their names and order before confirming.

![Pagekin 1.5.3 manuscript preview showing The Ferry Receipt followed by Locker Nine](numbered.png)
