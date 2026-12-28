---
stage: permanent
tags: [optimization]
---
To make a loss smaller, step against its slope. Repeat.

$$
w \leftarrow w - \eta \, \nabla L(w)
$$

$\eta$ is the learning rate. Too small takes forever, too large jumps over the valley. See [[A large learning rate overshoots]].

```python
def descend(slope, w, rate=0.1, steps=50):
    for _ in range(steps):
        w -= rate * slope(w)
    return w

descend(lambda w: 2 * (w - 3), w=0.0)  # close to 3
```

The slope comes from [[Derivatives]]. In a network, [[Backpropagation]] finds it.

```quasar-card
id: sample-descent
q: Write one step of gradient descent.
a: $w \leftarrow w - \eta \, \nabla L(w)$
```

```quasar-card
id: sample-rate
q: What do you see when the learning rate is too large?
a: The loss jumps around or grows.
```
