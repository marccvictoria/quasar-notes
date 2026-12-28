---
stage: permanent
---
For a function inside another, multiply the rates:

$$
(f \circ g)'(x) = f'(g(x)) \cdot g'(x)
$$

Example: $\sin(x^2)$ becomes $\cos(x^2) \cdot 2x$.

[[Backpropagation]] is this rule, applied layer by layer.

```quasar-card
id: sample-chain
q: What is the derivative of $\sin(x^2)$?
a: $2x \cos(x^2)$
```
