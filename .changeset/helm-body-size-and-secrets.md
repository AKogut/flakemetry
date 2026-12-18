---
'@flakemetry/api': patch
---

The Helm chart, now 0.1.6, sends new secrets to the pods. Before, `helm upgrade` with a new value changed the Secret and left the pods running with the old one until something restarted them. Now each deployment carries a checksum of the Secret and of the database CA, so an upgrade replaces the pods when one of them changed. The first upgrade to this chart replaces them once. With `existingSecret` the chart cannot see the values, so restart the deployments yourself after you change it.

The example values set the request size of ingress-nginx to 8 MiB, the limit of the api. Before, ingress-nginx refused every run over 1 MB with `413`, the reporter said that the upload was skipped, and the run was missing from the dashboard. If you copied the example, add `nginx.ingress.kubernetes.io/proxy-body-size: 8m` to `ingress.annotations` in your values. Runs that were refused are lost unless you upload their results again.
