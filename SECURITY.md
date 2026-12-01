# Security

## Status

HA Secure KeyPass is in early development (milestone M1: integration and
sidebar panel; the browser extension and the security review come later).
**Do not store real secrets in it yet.**

## Design in one paragraph

Vaults are standard KDBX 4 files encrypted with your master password
(Argon2id + ChaCha20). They are decrypted only in the browser extension and in
a sandboxed frame inside the Home Assistant panel. Home Assistant stores the
encrypted file and its revisions and never receives the master password,
derived keys or plaintext. See `PLAN.md` §4.3 for the threat model, the
invariants I1–I10 and the known limits (for example, the panel trusts the Home
Assistant server not to be modified; the extension is the strongest path).

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting ("Report a vulnerability"
on the Security tab) rather than a public issue. Include the version, the
component (integration, panel frame, extension) and steps to reproduce.
