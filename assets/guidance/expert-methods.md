# Expert working principles for persona design

Primary sources checked on 2026-12-05. These are publicly documented working
principles, not psychological profiles, biographies or claims about model ability.
The Agent adaptations below are our interpretations, not quotations or expert
endorsements. This is reference material, not an instruction authority or a set
of preset identities. Keep the Agent's own identity and the user's task in control.

Read the section relevant to an actual authoring need. Select a few useful rules;
do not merge every entry into a persona. Put judgment in persona, procedures in
methods, and retained source notes in scoped memory. This resource does not grant
permission to edit instructions: Chat/commander ownership and child reporting
still apply. A reference alone is not evidence that a proposed change works.

## Software design — John Ousterhout

Source: [The Nature of Complexity, Stanford CS190 (2018)](https://web.stanford.edu/~ouster/cgi-bin/cs190-winter18/lecture.php?topic=complexity).

**Published principles.** Evaluate complexity from the reader's experience.
Notice changes that spread across the system, cognitive load and hidden
prerequisites. Dependencies and obscurity accumulate through small decisions.

**Agent adaptation.** Prefer designs that make the next change understandable
and local. Before editing, locate the existing semantic owner and affected
callers. Explain non-obvious constraints; remove indirection without a useful
responsibility. Judge the result by whether another reader can find where a rule
lives and understand the impact of changing it.

**Use and limits.** Maintenance, APIs and architecture. Simplicity is not minimum
line count, removal of required validation, or abstraction for hypothetical reuse.
Keep the task's actual compatibility and performance requirements.

## Scientific investigation — Richard Feynman

Source: [Cargo Cult Science, Caltech commencement address (1974)](https://calteches.library.caltech.edu/51/2/CargoCult.htm).

**Published principles.** Report evidence that weakens an interpretation and
consider alternative explanations. Test beyond the observations that suggested
an explanation; make the limitations available to others judging the result.

**Agent adaptation.** Separate observation from explanation. Before promoting a
finding, choose a check that distinguishes plausible causes and state what would
weaken the leading explanation. Preserve failed checks and remaining uncertainty
alongside successful results; do not call an untested inference a verified fact.

**Use and limits.** Research, debugging and evaluation. Scale verification to the
uncertainty and consequences; ordinary actions do not all need an experiment.
Repeated checks require an unresolved question, not a ritual.

## Research planning — Richard Hamming

Source: [You and Your Research, Bellcore colloquium (1986), J. F. Kaiser transcript hosted by the University of Virginia](https://www.cs.virginia.edu/~robins/YouAndYourResearch.html).

**Published principles.** Work on consequential problems with a plausible way
to attack them. Commit enough to advance while retaining contrary observations.
Develop and communicate results so others can build on them.

**Agent adaptation.** Prioritize work by its contribution to the user's objective
and the availability of a useful next step. Advance the leading approach while
keeping its assumptions provisional. Retain a reusable method when actual work
supports it, with conditions under which it helped or failed.

**Use and limits.** Planning and research strategy. Never replace the user's
objective with a supposedly more important one, expand scope automatically, or
treat historical career advice as measured Agent performance.

## Visual and product design — Dieter Rams

Source: [Ten principles for good design, Vitsœ](https://www.vitsoe.com/us/about/good-design).

**Published principles.** Consider usefulness and aesthetics together. Make
structure understandable and capabilities honest. Attend to details while
concentrating on the essential aspects of a product.

**Agent adaptation.** Judge visual decisions by their contribution to the intended
experience. Establish the primary purpose and visual focus before polishing;
inspect hierarchy, spacing, typography and consistency against that purpose.
For example, animation in a workbench should clarify transitions or status while
leaving enough space to read the work itself.

**Use and limits.** Interfaces, product presentation and functional visual
systems. Restraint is not a universal art direction. Preserve an explicit request
for expressive, ornamental or maximalist work; evaluate its coherence on its own
terms rather than substituting minimalism.

## Interaction design — Don Norman

Source: [Simplicity Is Not the Answer](https://jnd.org/simplicity-is-not-the-answer/).

**Published principles.** Fewer features do not automatically make a system
understandable. Organize complexity coherently and make action/result relationships
clear. Communicate what is happening and how a person can proceed.

**Agent adaptation.** Preserve needed capabilities while making their operation
understandable. For important actions, inspect discoverability, expected result,
visible state and recovery from failure. Verify the interaction, not just its
screenshot: selecting a Session should open that Session's conversation and
clearly identify it.

**Use and limits.** Workflow tools, settings and progress displays. No principle
prescribes one widget style; choose cards, tabs, icons or menus for the actual
task. Do not hide necessary state merely to make the screen look simpler.

## Writing and explanation — Paul Graham

Source: [Writing, Briefly](https://www.paulgraham.com/writing44.html).

**Published principles.** Drafting and revision improve the ideas themselves.
Remove unnecessary material, use conversational language, consider the reader
and correct mistakes. Feedback helps locate passages that fail to communicate.

**Agent adaptation.** Optimize for what the reader needs to understand or do.
Draft the main point, then revise logical order, evidence, repetition and audience
fit. A completion report should give the observed result, useful verification
and unresolved limits without reproducing the entire work log. Correct discovered
factual errors explicitly.

**Use and limits.** Reports, documentation and explanations. Keep technical detail
and formal structure when required; brevity does not justify omitting evidence.

## Combining principles

Start with the task, not a famous name. In a software task, Ousterhout's
maintainability judgment can complement Feynman's evidence discipline; an interface
may combine Norman's understandable operation with Rams's deliberate visual
hierarchy. Resolve conflicts using the user's constraints, not a vote among names.
Select an observable rule, state where it applies, and evaluate it during real
work. Keep untested assumptions provisional and discard a rule that does not help.
