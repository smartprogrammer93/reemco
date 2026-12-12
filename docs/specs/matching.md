# Matching rules: what is one product

The catalog holds one product row per sellable unit, and the card a shopper
sees carries every Kuwait store that sells that unit. This page states the
rules the matcher applies to the cases the Phase 1 review found split.

## Region and edition qualifiers are not identity

A Kuwait retailer sells the same console through several regional channels and
labels it accordingly: "Middle East Version", "R2 European Version", "Arabic
Edition", "Official Version", "Blu-ray Edition", "E Chassis". Those words name
the market or the channel, not a different product, so they do not create a
second card. The same console at Jarir, Blink, Alpha Store, Wibi, Zayoom,
Taw9eel and Best is one product row and one card, and the card shows the
lowest total across every store.

The retailer's own label is not lost: it stays on the offer, so the shopper
still reads which listing a price belongs to.

A retailer's own part number is a regional label, not identity. Jarir, Alpha
Store and Taw9eel print CFI-2116A01Y, CFI-2016A01Y or their own AC10606 for the
same Disc console; when both titles state the same form, the difference does
not split the card. A GTIN still decides: a barcode is the sellable SKU itself.

A store's duplicate listing is not a second product. Wibi publishes the same
1 TB Disc console under two Shopify ids; when both rows state the same storage,
the twin repair joins them, because the shared store is the duplicate listing,
not two different SKUs.

A Shopify vendor string is the retailer's own label for the brand ("dji" and
"new market general trading company credit" on the same DJI kit). The twin
repair reads the accessory's house from the row's title and brand, never from
the union of the retailers' vendor strings; two houses that differ on the row
still keep a lens protector apart.

## The console's medium is identity

A Disc console is not the Digital one, and neither is the Pro. The medium is
read as the product's `form` axis, and two stated different forms never join —
including through a shared chassis MPN (both the PS5 Slim Disc and the Digital
25th/30th Anniversary editions print `CFI-2016`). A listing that names both
("Disc/Digital compatible") names neither and keeps the shelf class.

## A kit's transmitter count is identity

The same model name is sold as different kits. DJI sells the Mic Mini 2 as a
1 TX + 1 RX kit and as a 2 TX + 1 RX + charging case kit, and the canonical
model line folds both to the same words ("tx1"), so the count is read from the
title (`1 TX`, `2 TX`, `2 Transmitters`) as its own hard axis, like the
console's medium. A stated 1 never joins a stated 2 — not through the twin
repair, not through an alias, not through a shared accessory job or a shared
part number. The two kits are variants of one family (they keep their own rows
and can share a family head), and a title that states no count is unknown, not
a third kit.

The split is what keeps a shopper from paying the smaller kit's price: before
the rule, the Wibi and Zayoom 1 TX listings at KD 20.000 sat on the 2 TX card
whose real lowest price is noon's KD 28.530.

## Colourways are one card

Colour is a variant, not a product. Each colourway keeps its own row (so a
price is compared only inside the same colour), and the rows of one model and
storage are folded into one card with a colour picker. Arabic colour adjectives
("فضية", "ذهبية") fold to the same colour vocabulary as "Silver" and "Gold",
so an Arabic title cannot fork a row per colour.

## What still separates two rows

Storage, capacity, pack size, RAM, screen size, model number, bundle state,
condition grade, counted features (3 vs 2 compartments), accessory job (a case
is not a lens protector), the transmitter count of a mic kit and the source
brand of an accessory.
