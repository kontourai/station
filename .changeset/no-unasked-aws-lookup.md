---
'@kontourai/station-sdk': patch
---

Station opens without waiting for AWS. It looks for working AWS credentials only
where Amazon Bedrock is added as a provider, and remembers for five minutes when
there are none. It still offers Bedrock when this computer has a trace of AWS
credentials, but no longer adds it by itself.
