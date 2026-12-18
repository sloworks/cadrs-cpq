# Admin users and product owners

The admin page has two kinds of account. Everyone signed in sees every product, quote, price,
extra, setting and user; what they may **change** depends on the account. The server checks every
change (403 otherwise); the page only greys out what the server would refuse.

| | User | Super admin |
| --- | --- | --- |
| Upload a new product | yes, and becomes one of its owners | yes |
| A product they own: new versions, version in use, publish or unpublish, delete versions, remove the product (with its quotes), labels, owners | yes | every product |
| Quotes of a product they own: edit, send | yes | every quote |
| Extras offered on a product they own | yes | all |
| Extras offered on all products | no | yes |
| Price lines whose code prices only their products, or no product yet | yes | all |
| Price lines whose code also prices another owner's product, and `BASE` | no | yes |
| Price list name, currency, discounts (for all, a category or a product) | no | yes |
| Settings (seller, order handler, terms) | no | yes |
| Add users, deactivate, set a password, make super admin | no | yes, not on their own account |
| Change their own password | yes | yes |

The admin created with the setup token is a super admin. The bearer token
(`tools/upload-package.php`) acts as a super admin; a product it creates is owned only by the
`?owners=` it names.

## What is global

Price lines are one list keyed by price code, and one code can price several products (a leg, a
delivery). So a code belongs to whoever owns **every** product it prices: the codes in the BOMs of
each product's published version (or newest ready one), plus the codes of extras offered on it.
`BASE` and the codes of extras offered on all products price every product, so they are the super
admin's. A code that no product uses yet is free to add, so an owner can price a product before
uploading it.

Discounts, currency, settings and users affect every product and are the super admin's.

## Owners

- A product has at least one owner. Owners and super admins change the owner list
  (**Products → Edit owners**).
- On upload, the page offers the other active users as extra owners of a new product; the
  uploader is always an owner, or they could not send the files.
- A deactivated user cannot sign in and their sessions end; they stay listed as owners until
  someone removes them. Activating them again restores everything.
- A user who is removed as owner keeps seeing the product.

## Passwords

A super admin sets a new user's password and tells it to them; **Set password** resets a forgotten
one, unlocks the account and signs out its sessions. Each user can change their own password
under **Users**. There is no email reset link: the CPQ does not send email to admins other than
the order handler.

## Sign-out after no activity

**Settings → Sign-in → Sign out after this many minutes without activity** (super admin; 60 by
default, 0 or empty never, at most 480, since a session ends after 8 hours anyway). The server
ends a session that has made no request for that long, whatever the page does. The admin page
also returns to the sign-in page when no admin tab in that browser has had a click, key or mouse
move for that long, and while someone types without saving it tells the server they are still
there. A database made before this needs `db/updates/2026-12-18-idle-sign-out.sql` once.

## Database

`admin_users.is_super`, `admin_users.active` and the `product_owners` table. A database made
before them needs `db/updates/2026-12-14-admin-users.sql` once: it makes the existing admins super
admins and owners of the existing products.
