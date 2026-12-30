# PDF to EPUB

Turns a PDF into an EPUB with real, resizable text, in the browser. The PDF is not uploaded anywhere.

- Rebuilds reading order (also two columns), paragraphs, headings, chapters, lists and footnotes; removes running headers and page numbers
- Figures, tables and formulas stay as pictures
- Scanned pages are kept as pictures (there is no text recognition)

Page: https://tanmayjbadhan.github.io/pdf-to-epub/

An ESP32 e-paper reader loads `reader.js` from here into its own web page: `pdfToEpub(file, { say, askPassword, tables })` returns `{ epub, scans, pages }`.

`vendor/` holds pdf.js (Apache License 2.0) and its image decoders, with their licences.
