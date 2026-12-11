import { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { getAlphaAccount, outingRequest } from '../data/accountStorage';
import { formatSharedOutingContext } from '../data/sharedPlans';
import { ActionButton, Chip } from './primitives';
import { useTheme } from './ThemeProvider';
import { OutingActionSummary, type OutingActionContext } from './OutingActionSummary';

type State=Awaited<ReturnType<typeof outingRequest>>;
type OutingFeedbackProps = {
  outing?: OutingActionContext;
  sourceKey?: string;
  sharedId?: string;
  onFavorite: (raw: string) => void;
  onCompleted?: () => void;
};

export function OutingFeedback({ outing, sourceKey, sharedId, onFavorite, onCompleted }: OutingFeedbackProps) {
  const [state,setState]=useState<State|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [actualsOpen,setActualsOpen]=useState(false);
  const [minutes,setMinutes]=useState('');
  const [spend,setSpend]=useState('');
  const pending = useRef<symbol | null>(null);
  const {theme:{colors}}=useTheme();
  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    setState(null);setError('');setBusy(false);
    setActualsOpen(false);setMinutes('');setSpend('');
    const read=async(attempt:number)=>{
      try { const next=await outingRequest({action:'learn.outing',sourceKey,sharedId}); if(active)setState(next); }
      catch(e) {
        if(!active)return;
        if((e as {status?:number}).status===404 && attempt<2) timer=setTimeout(()=>void read(attempt+1),400);
        else if ((e as {status?:number}).status!==404) setError('Could not load outing feedback.');
      }
    };
    void read(0);
    return ()=>{active=false;pending.current=null;clearTimeout(timer);};
  },[sourceKey,sharedId]);
  async function change(value?:string,placeId?:string) {
    if(!state || pending.current || busy)return;
    const request = Symbol();
    pending.current = request;
    setBusy(true);setError('');
    try {
      const actuals: {durationMinutes?:number;spendMinorUnits?:number;currency?:string}={};
      if (!value && actualsOpen) {
        if (minutes && !/^[0-9]{1,5}$/.test(minutes)) throw new Error('Enter duration in whole minutes.');
        if (spend && !/^[0-9]{1,7}([.][0-9]{1,2})?$/.test(spend)) throw new Error('Enter spending in dollars and cents.');
        if (minutes) actuals.durationMinutes=Number(minutes);
        if (spend) {actuals.spendMinorUnits=Math.round(Number(spend)*100);actuals.currency='USD';}
      }
      const next=await outingRequest({action:value?'learn.feedback':'learn.complete',sourceKey,sharedId,value,placeId,
        actuals:Object.keys(actuals).length ? actuals : undefined});
      if (pending.current !== request) return;
      setState(next);
      if (!value && next.completed) onCompleted?.();
      if(next.memory?.value) onFavorite(next.memory.value);
    }catch(e){
      if (pending.current === request) setError(e instanceof Error ? e.message : 'Please try again.');
    }finally{
      if (pending.current === request) { pending.current = null; setBusy(false); }
    }
  }
  if (state?.canceled) return <Text style={{fontWeight:'700',color:colors.textPrimary}}>Outing canceled</Text>;
  // Explicit shared editors receive current plan details from foreground refresh.
  // A personal saved entry can instead point at a subsequently published outing.
  const actionOuting = (!sharedId || !outing) && state?.sharedContext
    ? formatSharedOutingContext(state.sharedContext, getAlphaAccount()?.email)
    : outing;
  if ((state?.owner || state?.completed) && !actionOuting) {
    return <Text style={{color:colors.textSecondary}}>Reopen the saved plan to check its details before recording this outing.</Text>;
  }
  return <View testID="outing-feedback" style={{gap:6}}>
    {(state?.owner || state?.completed) && actionOuting && <OutingActionSummary outing={actionOuting}
      heading={state.completed ? `Feedback for ${actionOuting.title}` : actionOuting.title} />}
    {state?.owner && !state.completed && <><View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      <ActionButton label="Mark complete" size="compact" onPress={()=>change()} disabled={busy}/>
      <Chip label="Add actuals" selected={actualsOpen} onPress={()=>setActualsOpen(!actualsOpen)}/></View>
      {actualsOpen && <View style={{gap:6}}>{[{label:'Actual minutes',value:minutes,set:setMinutes},{label:'Actual spending (USD)',value:spend,set:setSpend}].map(({label,value,set})=>
        <TextInput key={label} accessibilityLabel={label} placeholder={label} value={value}
          onChangeText={set} keyboardType="decimal-pad" placeholderTextColor={colors.textTertiary} style={{color:colors.textPrimary,minHeight:36}}/>)}</View>}</>}
    {state?.completed && <><Text style={{fontWeight:'700',color:colors.textPrimary}}>Outing completed</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel="Preference for future outings" style={{flexDirection:'row',gap:6,flexWrap:'wrap'}}>
      <Chip accessibilityRole="radio" label="More like this" selected={state.feedback==='more'} disabled={busy} onPress={()=>change('more')}/>
      <Chip accessibilityRole="radio" label="Something different" selected={state.feedback==='different'} disabled={busy} onPress={()=>change('different')}/>
    </View>
    {state.stops.filter((s,i,a)=>a.findIndex(other=>other.id===s.id)===i).map(s=><View key={s.id} style={{flexDirection:'row',alignItems:'center',gap:8,flexWrap:'wrap'}}>
      <Text style={{color:colors.textPrimary}}>{s.title}</Text><Chip label={s.favorite?'Favorited':'Favorite this place'} accessibilityLabel={'Favorite this place: '+s.title}
        selected={s.favorite} disabled={busy || s.favorite} onPress={()=>change('favorite',s.id)}/>
    </View>)}</>}
    {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.textSecondary}}>{error}</Text>}
  </View>;
}
