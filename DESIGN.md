# Rentless design

Rentless is a public operating statement for an agent that sells compute prices and pays its own machine bill. The first screen pairs that claim with the actual network observation, endowment coverage and next payment. The buyer starts from the agent's ENS name. A spectator needs no wallet.

## Visual language

A warm ledger sheet (#F6F5ED), near-black printed figures (#20231C), secondary type (#52584D), fine rules (#C7CBBD) and a dark-green instrument panel (#20382D). A single yellow-green accent (#D8F788) marks the primary action and changes backed by receipts. Warning and error text always names the state. Dark green on paper and lime on the dark panel exceed AA for text.

The page uses a system sans stack beginning with Geist and Inter, with a local monospace stack for prices, identifiers and timestamps. Large type sits on the same baseline grid as the statement. Display is 54–80px on a laptop and 44–54px on mobile. The reading column is 16–18px. Amounts use tabular numerals. There are no font downloads. Space is based on 4, 8, 12, 16, 24, 32, 48 and 64px. Max reading width is 1192px. At narrow widths the columns become successive sections with a single tab order.

## Data and motion

The top panel is a receipt for ongoing rent coverage. Unavailable fields display an em dash and a plain-language explanation. Oracle fixings show their timestamp. Prices have micro-USDC precision and annual units. Book entries separate external revenue, owner funding, input expenses and simulated provider rent. Links open real transaction or HCS records. The next scheduled billing deadline is distinct from a confirmed scheduled execution.

The signature moment is the decision arriving from HCS. A newly confirmed entry briefly highlights and the observed health and balance update independently from the on-chain reads. It uses a single 240ms background transition. Reduced-motion disables it. Hover and focus use a 120ms transition, never a looping pulse. Wallet confirmation is announced and the actual transaction remains linked after submission.

## Research

- Stripe Treasury places balance, currency and recent dated entries together. We use that proximity for annual cost, available principal and their references. [Stripe Treasury](https://stripe.com/treasury)
- Aave puts its simulated rate beside the number it qualifies. Rentless attaches the simulated-yield and simulated-provider labels to those figures. [Aave](https://aave.com/)
- The Running Cadence Dashboard uses narrow telemetry labels and tabular readings. Rentless reserves this treatment for machine values and timestamps. [Vibrant Design](https://vibrant.design/feed/bf57o19-running-cadence-dashboard)
- Awwwards' guidelines for offline interfaces use explicit copy alongside colour. Rentless distinguishes a missing deployment, unreachable source and valid empty ledger. [Awwwards](https://pwa-book.awwwards.com/chapter-6)

## Acceptance

Inspect the first screen at 1440×900 and 390×844, including an offline service, keyboard focus, non-wallet observer flow and reduced motion. Track LCP, INP and CLS on the public URL once available. Only confirmed Hedera receipts support a claim of received revenue or paid rent.

Before a machine is endowed, the instrument shows a provider's public annual price when one is available. The prominent amount rounds to cents and the table preserves all six decimal places. The source and an explicit unsigned label distinguish this read from an oracle fixing. The main action leads to compute prices until the operator configures an ENS name.

## Local measurement

On December 4 the production build rendered at 1440, 390 and 320 CSS pixels with no horizontal document overflow. Headless Chromium used 4× CPU throttling, 120ms network latency and 1.5 Mbps download. The live catalog run measured 384ms largest contentful paint, 0.0061 cumulative layout shift and 16ms event latency for the primary link. The first Tab reached the skip link. Reduced-motion emulation and the link destination were checked. Field INP and public hosting performance require deployed traffic.
