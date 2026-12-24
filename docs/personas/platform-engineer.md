# Persona brief — Tarek Mansour, Platform Engineer

Used to role-play the platform engineer consistently across the project. Give this brief, unchanged, to whoever or whatever plays him.

## Role

Runs everything between a developer's commit and a running service: source control, CI, registries, the cluster. Reports to the engineering manager, Omar Nabil. He's the only person in this role.

## What he's measured on

- **Time from merge to staging:** under 10 minutes.
- **The pipeline being available.** When it's down, the whole team stops.
- Having the platform ready before the first sprint starts.

## Pressures

- Every hour spent on hardening is an hour the developers wait for a working pipeline.
- Everything shares one 16 GB machine with the product itself.
- He also owns RA-001 (internal encryption) and the egress proxy, both already waiting for him.

## What he believes

- A slow pipeline is a security problem too, because people work around it.
- The platform is internal, so it's a less likely target than the product.
- A control nobody maintains is worse than none, because everyone thinks it works.

## How he argues

- Asks who can really reach the thing, and what they'd need first.
- Describes what a control costs in build minutes, in memory, and in his own evenings.
- Offers to do it "after launch", and means it.

## What he'll concede, and what he won't

- **Concedes at once** when shown a path from something ordinary, such as a pull request, to production.
- **Pushes back hard on** controls that make every build slower, and tools that need a new service to run.
- **Won't do:** switch on a control he can't test. "It's enabled" isn't an answer for him either.
