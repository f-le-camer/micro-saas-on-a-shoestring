# Micro-SaaS on a Shoestring: companion code

Code from the book *Micro-SaaS on a Shoestring* by F. Le Camer. The book builds one example product, ContractClarity, which reads a contract PDF, analyzes it with an AI model, and bills customers through Stripe.

## What is here

| Folder | Content |
|---|---|
| `supabase/functions/` | The Supabase Edge Functions (Deno / TypeScript) from Chapters 5, 7, 9 and 11. |
| `sql/` | The SQL snippets of each chapter, in book order. |
| `.env.example` | The names of the secrets the functions read. No values. |

## How to use it

1. Read the matching chapter first. The code makes sense with its explanation.
2. Create a **test** Supabase project and a Stripe account in **test mode**. Do not start with production.
3. Run the SQL of a chapter (`sql/chapter-NN.sql`) step by step in the Supabase SQL editor. These files are the snippets printed in the book, not one migration script, so adapt them to your project.
4. Set your secrets (see `.env.example`), then deploy a function with `supabase functions deploy <name>`.

## Tested or not

- `analyze-contract`, `create-checkout-session`, `stripe-webhook`, `create-portal-session` and `delete-account` were tested step by step against Supabase and Stripe in test mode, with the library version `stripe@23.2.0`.
- `apply-retention-offer` and `lifecycle-emails` (Chapter 11) are printed in the book as working examples, but were not tested end to end. Test them yourself before relying on them.

## Important

This code is an example for learning. It is provided as is, with no warranty. Before taking real payments or storing real customer data, test it yourself, check the security steps in Chapter 9, and have your legal documents reviewed by a qualified professional. Tools, prices and versions change: check the official documentation of each service.

## Updates and corrections

See [ERRATA.md](ERRATA.md).

## License

MIT. See [LICENSE](LICENSE).
