# A message delivered to a run that `stopWhen` ends is stored but never answered

A run's first model call streams a sentence, then calls a tool. While that call is still streaming, a second user message arrives with `sendMessage()`. It is accepted as `deliver` into the running run. The run then stops after the tool step, because of `stopWhen`, `onIterationComplete` returning `{ continue: false }`, or `maxSteps`. The second message is saved to the thread, but no model call ever sees it and no follow-up run starts.

Stub model, in-memory storage. No network and no API key.

```sh
npm install
npm run repro
```

Output on `@mastra/core` 1.89.0 (same on 1.90.0-alpha.6):

```
Agent        no stop condition                   : follow-up accepted=deliver (same run), model calls=2, model saw follow-up=yes, follow-up stored in thread=yes
Agent        stopWhen                            : follow-up accepted=deliver (same run), model calls=1, model saw follow-up=NO, follow-up stored in thread=yes
Agent        onIterationComplete                 : follow-up accepted=deliver (same run), model calls=1, model saw follow-up=NO, follow-up stored in thread=yes
Agent        maxSteps: 1                         : follow-up accepted=deliver (same run), model calls=1, model saw follow-up=NO, follow-up stored in thread=yes
Agent        onIterationComplete, checks messages: follow-up accepted=deliver (same run), model calls=2, model saw follow-up=yes, follow-up stored in thread=yes
DurableAgent no stop condition                   : follow-up accepted=deliver (same run), model calls=2, model saw follow-up=yes, follow-up stored in thread=yes
DurableAgent stopWhen                            : follow-up accepted=deliver (same run), model calls=1, model saw follow-up=NO, follow-up stored in thread=yes
DurableAgent onIterationComplete                 : follow-up accepted=deliver (same run), model calls=1, model saw follow-up=NO, follow-up stored in thread=yes
DurableAgent maxSteps: 1                         : follow-up accepted=deliver (same run), model calls=1, model saw follow-up=NO, follow-up stored in thread=yes
DurableAgent onIterationComplete, checks messages: follow-up accepted=deliver (same run), model calls=2, model saw follow-up=yes, follow-up stored in thread=yes
```

The loop drains queued signals into the transcript before it decides whether to continue. When the stop condition matches, the drained message stays in the transcript and is saved, but the loop never makes the request that would answer it.

The last case is a workaround. `onIterationComplete` also gets `messages`, which include the drained message, so it can stop only when the last message is still the assistant's. `stopWhen` gets only `steps` and can't tell.
