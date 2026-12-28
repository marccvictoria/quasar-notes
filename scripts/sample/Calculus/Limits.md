---
stage: permanent
tags: [calculus]
---
A limit says what a function gets close to, even if it never arrives.

$$
\lim_{x \to a} f(x) = L
$$

The value at $a$ itself doesn't matter. $\frac{\sin x}{x}$ has no value at 0, but its limit there is 1.

> [!tip] Check both sides
> If the limits from the left and the right differ, there is no limit.

[[Derivatives]] and [[Riemann sums]] are both limits. [[Continuity]] is what you get when the limit is also the value.

```quasar-card
id: sample-limit
q: What does $\lim_{x \to a} f(x) = L$ say about $f(a)$?
a: Nothing. $f(a)$ can be something else, or not exist.
```

```quasar-card
id: sample-sinx
q: What is $\lim_{x \to 0} \frac{\sin x}{x}$?
a: 1
```
