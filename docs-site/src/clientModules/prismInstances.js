// The REST reference's renderer makes the bundler hand the full `prismjs` to every module that
// names `Prism`. Two things broke without this file, on every page with a code block:
//
// - that Prism highlights the page by itself as it loads, before React hydrates, so hydration
//   failed and the page was rendered a second time;
// - the extra languages of `prism.additionalLanguages` registered on that Prism instead of the
//   one the code blocks use, so bash, java, sql and properties blocks had no colours.
import FullPrism from 'prismjs';
import {Prism as CodeBlockPrism} from 'prism-react-renderer';

FullPrism.manual = true;
for (const [name, grammar] of Object.entries(FullPrism.languages)) {
  if (typeof grammar !== 'function' && !(name in CodeBlockPrism.languages)) {
    CodeBlockPrism.languages[name] = grammar;
  }
}
