---
stage: permanent
---
Backpropagation works out how much each weight adds to the error, from the last layer to the first. It's the [[Chain rule]] with the results of later layers kept, so nothing is computed twice.

- [x] Derive it for one layer
- [x] Derive it for two
- [ ] Write it without looking anything up

```quasar-card
id: sample-backprop
q: Why does backpropagation start at the last layer?
a: Each layer needs the result of the one after it, so going backwards computes everything once.
```
