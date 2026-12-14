# Languages

The CPQ speaks English (`en`) and Finnish (`fi`). Each side has its own words in files with the
same keys in every language:

| Side | Files | Used by |
| --- | --- | --- |
| Server (PHP) | `src/Lang/en.php`, `src/Lang/fi.php`, read by `Cpq\Core\I18n` | quote PDF, emails, configurator messages (limits, steps, rules), every refusal the API answers |
| Pages (TypeScript) | `web/src/i18n/en.ts`, `web/src/i18n/fi.ts`, read by `web/src/i18n/index.ts` | configurator, customer's quote page, admin |

A placeholder is `{name}` in both. A server refusal is thrown as `UserError('err.key', [vars])`
(`ManifestError` and `UploadError` are kinds of it) and answered in the request's language; its
English text is the exception message, for logs.

## Which language

- **Pages**: `?lang=fi` in the address, else the language last picked with the page's switch
  (saved in the browser), else the browser's languages, else English. The customer's quote page
  starts in the quote's own language instead of the saved one.
- **API**: `?lang=`, else the `Accept-Language` header; the pages send the language they show. A
  quote is made in the language its request names (`language`), and its PDF, customer email and
  accept page stay in it. The order handler's emails are in the `orderHandlerLanguage` setting.

## Labels

What the customer reads that the admin types has a text per language:

- **Product, option and choice names**: from the package (`label`: a string, or `{"en": …, "fi": …}`;
  [package-format.md](package-format.md)), overridden per language under **Products → Edit labels**.
- **Price lines, discounts, extras**: a field per language on **Prices** and **Extras**. Stored as
  `labels_json` (`{"en": …, "fi": …}`) beside `label`, which holds the default language's text. An
  empty field shows the default language's label (`defaultLanguage` in `config.php`).
- **Terms**: `quoteTerms`, and `quoteTermsFi` for Finnish quotes (empty: `quoteTerms`).

A database made before languages needs `db/updates/2026-12-14-languages.sql` once.

## Adding a language

1. `src/Lang/<code>.php` with every key of `en.php`, and the code in `I18n::LANGUAGES`.
2. `web/src/i18n/<code>.ts` typed `Messages`, and an entry in `FILES` in `web/src/i18n/index.ts`.
3. `lang.<code>` in every language file (its name), and `lang.self` in the new one.
4. Number and date styles in `I18n::money()`, `date()`, `number()` and `day()` in `index.ts` if
   they differ from English.

The settings page then shows terms for it, and the admin's label fields get a column for it.
`php tests/run.php` and `cd web && npm test` fail on a missing key or placeholder.

## Not yet

- The viewer's own panels (`web/viewer/`, on the viewer branch) have their texts in English; its
  language files follow the same shape in `web/viewer/src/i18n/`, separate from the CPQ's, as the
  viewer must not import CPQ code.
- Rule messages in the package are per language from CADrs (`message: {"en": …, "fi": …}`); the
  admin cannot edit them yet.
- A quote's language cannot be changed on the admin page.
- `api.php`'s install messages and `tools/` stay in English.
