# 💶 Financing Calculator

The **Financing** page works out what a listing would cost you every month, and whether that fits
your household.

Every job declares whether it searches to **rent** or to **buy**, and the page has one tab for each.
Both share the same household block (income for one or two people, living costs, any loan you are
already paying off) and the same rule of thumb: housing costs plus existing debt at or below 35 % of
net income.

## Renting

Portals quote Kaltmiete, households pay warm. Set the Nebenkosten surcharge once, and Fredy reports
the highest cold rent you can take on, what that comes to warm, and what is left over each month.
The renting tab asks for nothing beyond that.

Some portals quote a rent with the running charges already in it instead: a French rent *charges
comprises*, an immowelt Warmmiete. Fredy records which kind each stored rent is, and the verdict
accounts for it. A rent quoted with the charges is measured against your warm-rent ceiling as it
stands, with no surcharge added on top, in the verdict chip, the affordability filter, the rent card
and the `calculate_financing` answer alike; the rent card shows the charges the advert states
instead of an estimate. Rents quoted without the charges, and those whose portal does not say, are
judged exactly as before.

## Buying

The buying tab models the purchase the way a European bank would, as an **Annuitätendarlehen**:

- the **monthly rate**, and how it splits into interest and repayment over the years
- the **Kaufnebenkosten**: Grunderwerbsteuer for your Bundesland, Notar + Grundbuch, and the
  Maklerprovision. On a 400.000 € house in NRW these add roughly 46.000 € that you have to finance
  or pay out of your own pocket
- the **Restschuld** left when the Zinsbindung runs out, which you have to refinance at whatever
  rates exist then
- the **age at which you and your partner become debt-free**
- the **highest purchase price** that keeps you inside the 35 % rule

Loan scenarios can be compared side by side, each with a Sollzins, a Tilgung, a Zinsbindung, a
monthly rate and an optional Sondertilgung. Tilgung and monthly rate describe the same thing from
opposite ends, so editing one rewrites the other and you can enter whichever figure you have. The
term is calculated at a constant Sollzins. Fredy does not guess what a follow-up loan will cost
after the Zinsbindung, it reports the Restschuld instead.

## Country: German or Dutch rules

**A listing is always judged with the rules of its own country.** A listing from Funda, Pararius or
Kamernet gets the Dutch rules below; every other listing the German model above. That holds for
the verdict chip, the affordability filter, the listing's finance card and the MCP
`calculate_financing` answer for a listing.

**The calculator itself** models a purchase with no listing behind it, so it asks which rules to
use: the **Calculate with the rules of** picker at the top of this page, German by default. It
decides both tabs and nothing else.

The Dutch figures are stored separately from the German ones (the Bundesland, the notary and
Makler percentages, the Nebenkosten surcharge), so both sets are kept whichever the calculator
shows.

For contributors: each country's rules are one module in `lib/services/finance/rules/`, and the
calculation is handed one. Rules for a further country are a third module there.

### Buying in the Netherlands

- **Kosten koper**: 2 % transfer tax (overdrachtsbelasting) on a home you live in. A starter aged
  18 to 34 buying a first home pays none up to the starter price cap. A home you will let out pays
  the investor rate. On top come the fixed fees for notary, valuation and mortgage advice, an
  optional buying agent, and the NHG fee when you buy with the national mortgage guarantee.
  Because most of these are fixed amounts, they come to a much smaller share of the price than
  German Kaufnebenkosten.
- **The loan** is an annuity repaid in full over 30 years. The instalment follows from the rate.
  You can type your own instalment to repay faster, and hand it back to the 30-year annuity with
  one click. The fixed-rate period (rentevaste periode) shows what is still owed when it ends.
- **The monthly cost is net**: the instalment less the mortgage interest deduction
  (hypotheekrenteaftrek). The deduction is the interest times the deduction rate, less the same
  rate on the eigenwoningforfait, using the purchase price as the WOZ value. Fredy uses the first
  month's figure, which shrinks as the loan is repaid. The 35 % rule, the verdict chips, the
  affordability filter and the highest affordable price are all judged on this net cost. A home
  you will let out gets no deduction.
- **100 % of the value**: Dutch banks lend at most the price, so the kosten koper have to come from
  savings. When your equity does not cover them, the page warns instead of refusing.

### Renting in the Netherlands

Dutch adverts quote the kale huur (base rent), sometimes with service costs. The Dutch surcharge
for service costs, gas, water and electricity defaults to 15 % and has its own field. A Kamernet
rent that already includes the utilities is judged as it is.

All Dutch figures are 2026 defaults and editable under "Costs and tax figures": transfer tax
rates, starter cap, notary, valuation, advice and agent fees, NHG fee and limit, interest deduction
rate and eigenwoningforfait. The Belastingdienst and NHG change them every year.

## Where the result shows up

Each tab saves and deletes on its own. Once one is saved, its verdict appears elsewhere:

- an **affordability filter** on the listings overview, next to the status and provider filters,
  plus a small verdict chip on each listing
- a **rent card or a financing card** on the listing detail page, whichever matches the job that
  found the listing

Which calculation a listing gets follows the deal type of its job, so a 1.200 € rent is never read
as a very cheap house. Nothing appears until the matching tab is filled in.

An LLM can ask the same question over MCP with the `calculate_financing` tool, which returns a
mortgage answer or a rent answer depending on the listing.

> **This is an estimate, not financial advice.** The Grunderwerbsteuer rates and the Dutch figures
> ship as editable defaults, and Bundesländer, the Belastingdienst and NHG change them from time to
> time. Check the figures that apply to you and get a binding offer from your bank (in the
> Netherlands: a mortgage adviser, who also works out your maximum mortgage from the Nibud income
> tables, which this page does not model) before committing to anything.
