# Helping with translations

VormCraft's translations were made without a speaker of each language checking them, so they are
marked Beta. If you know one of them well, your help is very welcome.

## Without any code

1. Use VormCraft in your language for a while (the globe button at the top).
2. For a text that is wrong or sounds odd: Help → Improve This Translation… → Report a wrong text….
3. When you have looked through the tools, menus, Settings and Library: I have checked this
   language…. Say what you checked and whether it is ready to lose its Beta mark.

Both open a short form on GitHub. Without an account, write to info@vormcraft.app.

## In the files

Each language is one file, `src/i18n/locales/<language>.json`: the English text on the left, the
translation on the right. Change only the right side.

- Keep everything in curly brackets, such as `{name}`: VormCraft fills it in. It may move within the sentence.
- `{n|# face|# faces}` chooses by number, and `#` is the number. Give as many forms as your
  language has: three in Russian (1, 2–4, 5 and more), one in Indonesian, Malay, Japanese,
  Chinese, Korean, Thai and Vietnamese, two in the others.
- `##` and what follows in an English text only explains which meaning is meant. Leave it out of the translation.
- Keep spaces and punctuation at the start and end: some texts are joined to others.
- Keep shortcuts (Ctrl+G) and example values (300,200) as they are.
- Use the same word for the same tool everywhere.

Check with `npx vitest run tests/i18n.test.ts`, then open a pull request.

## For the maintainer

- `node scripts/i18n-texts.mjs` shows how complete each language is; `todo <xx>` lists what is missing.
- When a speaker has checked a language: `node scripts/i18n-texts.mjs checked <xx> "<their name>"`
  removes its Beta mark.
