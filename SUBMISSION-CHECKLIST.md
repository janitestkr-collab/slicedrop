# SliceDrop verification

[Open the studio](https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev) · [Watch the demo](https://youtu.be/ZH6-eFbRjFk) · [Setup and screenshots](README.md)

1. Set the card to $10. Check each currency. The card keeps the same dollar value while the display changes. The demo wallet holds example balances.
2. Open the receipt. Compare the mint, CoinGecko price and Jupiter quote with the selected asset and amount. Turn on the weekend example and check its label. Turn it off before checking the current quote.
3. Wrap a short fictional note. Confirm the image size, reopen the share link and read the message. The receipt distinguishes a local signature from a confirmed Devnet transaction.
4. Check the [sample card](https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/g/sd_877hg5bp) and [Action metadata](https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev/api/actions/gift/sd_877hg5bp). Existing cards can expire. A newly wrapped card supplies another link. No signature or wallet approval is needed to view a card.
5. Run `npm test` for catalog, Action, price boundary and local preview checks. For the visual suite, start the local app and set `SLICEDROP_URL` to its loopback URL and `SLICEDROP_PREVIEW=1` before running `npm run test:e2e`. Set `SLICEDROP_CAPTURE_DIR` to a separate output directory to preserve the screenshots. The suite requires a Chromium executable.

[Data powered by CoinGecko](https://www.coingecko.com/en/api)
