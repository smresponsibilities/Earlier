export const reels = [
  {id:'review', name:'Code review', notes:['Read the failing test', 'Trace the boundary', 'Write the regression check'],
    frames:[['Worker reconnect','01 / Open the test','Expected a fresh database handle','Got: stale connection'],['Worker reconnect','02 / Inspect the callback','Close old connection','Invalidate the cached handle'],['Worker reconnect','03 / Re-run','New connection opened','Regression check passed']]},
  {id:'layout', name:'Layout study', notes:['Mark reading order', 'Compare spacing', 'Save the quieter version'],
    frames:[['Reading room','01 / Grid','Headline | Caption','Content | Sidebar'],['Reading room','02 / Rhythm','3 spacing sizes','One shared baseline'],['Reading room','03 / Compare','Clear opening sentence','More space before notes']]},
  {id:'recipe', name:'Recipe notes', notes:['Read the ingredients', 'Scale for two', 'Save prep order'],
    frames:[['Lemon rice','01 / Ingredients','Rice · lemon · curry leaves','Mustard seeds · peanuts'],['Lemon rice','02 / Scale','Two servings','Keep lemon to taste'],['Lemon rice','03 / Prep','Cool rice before tossing','Add lemon at the end']]},
  {id:'travel', name:'Route planning', notes:['Compare the outbound route', 'Look at the return', 'Keep the simple plan'],
    frames:[['Weekend train','01 / Outbound','Direct route','Leave room before check-in'],['Weekend train','02 / Return','Two possible departures','Shorter transfer first'],['Weekend train','03 / Save plan','Direct outbound','Flexible return']]},
] as const;
