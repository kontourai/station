# UI performance campaign: bounded visual evidence

Retention: retained review evidence for #5823 and its dependent shared-control
stylesheet increment. Replace only with superseding inspected evidence; these
captures are not current whole-application qualification.

All images are actual browser captures of Station fixtures, not generated
illustrations. `receipt.json` records copied-file SHA-256 digests and source
identities. Help and Actions contact sheets place the baseline on the left and
candidate on the right at native pixel dimensions. Desktop contact sheets were
displayed downscaled during overview inspection; no native-size desktop
inspection is claimed here. Phone contact sheets were inspected at full size.

## Help menu

The baseline production build is `b4b8a2b7cb11aa5e1f1acb4a6c15cdc27fbe5a60`;
the candidate build is `764fa672fb22fafc8ebba0ea7aeddf7ed33d0279`. The capture
checkout was `9c904c230923ad94cfec99c05c0f8c4145268ae9`; the original receipt
records no candidate source mismatches. These are a healthy Help menu over a
partial repository fixture: the visible repository-loading error is not a
successful repository flow. Both 390px pairs are pixel-identical; each 1440px
pair differs at nine pixels. No visible menu clipping was observed.

- [390px light](help-390-light.png)
- [390px dark](help-390-dark.png)
- [1440px light](help-1440-light.png)
- [1440px dark](help-1440-dark.png)

## Active-row Actions

The baseline is `9c904c230923ad94cfec99c05c0f8c4145268ae9`; the candidate is
`1ca17c18282238af187290e7900e7761607d1d7a`. The real Home/Inbox/composer owners
run against mocked Station data with one active chat. The phone images use a
390px **fine pointer**, not a physical touchscreen. The revealed Actions button
is wider; surrounding cards, composer and row placement show no new visible
clipping. Desktop menu frames are pixel-identical. The original paired run
also checked coarse-pointer frames separately; those frames are not embedded
in this retained subset. These images do not prove every page hit target.

- [390px light](actions-390-light.png)
- [390px dark](actions-390-dark.png)
- [1440px light](actions-1440-light.png)
- [1440px dark](actions-1440-dark.png)

## Portaled composer reset

These individual frames mount the existing real composer-owner fixture at
`e167d9d3b2d96b8a705f5bb75046b6577e16c7f9`. **Before** is an explicit fault
view: CSSOM removes only the new portaled mobile-reset selector. **After**
restores it. They are not captures of an entire pre-split application build.
The 390px reset height changes from 34.375px to 44px; desktop remains
37.171875px. The mobile panels remain readable with no observed clipping.

- [390px light before](reset-before-390-light.png)
- [390px light after](reset-after-390-light.png)
- [390px dark before](reset-before-390-dark.png)
- [390px dark after](reset-after-390-dark.png)

## Limits

Different source/build identities are intentional and explicit. None of these
captures establishes exact-final-head coverage, live-provider correctness,
physical-device or native-shell behavior, whole-Gallery acceptance, scripting
or journey-time improvement, or merge completion. Historical failures and
later source changes retain their separate evidence requirements.
