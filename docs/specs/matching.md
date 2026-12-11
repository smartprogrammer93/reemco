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

## The console's medium is identity

A Disc console is not the Digital one, and neither is the Pro. The medium is
read as the product's `form` axis, and two stated different forms never join —
including through a shared chassis MPN (both the PS5 Slim Disc and the Digital
25th/30th Anniversary editions print `CFI-2016`). A listing that names both
("Disc/Digital compatible") names neither and keeps the shelf class.

## Colourways are one card

Colour is a variant, not a product. Each colourway keeps its own row (so a
price is compared only inside the same colour), and the rows of one model and
storage are folded into one card with a colour picker. Arabic colour adjectives
("فضية", "ذهبية") fold to the same colour vocabulary as "Silver" and "Gold",
so an Arabic title cannot fork a row per colour.

## What still separates two rows

Storage, capacity, pack size, RAM, screen size, model number, bundle state,
condition grade, counted features (3 vs 2 compartments), accessory job (a case
is not a lens protector) and the source brand of an accessory.
