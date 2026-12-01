"use client";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useAuth } from '@clerk/nextjs';
import { PersonalStorage, activatePersonalStorage } from '@/lib/workspaces/personal-storage';
import { connectLayoutStorage } from '@/lib/stores/layout';
import { connectTransactionLayoutStorage } from '@/lib/stores/transaction-layout';
import { setLocalWorkspaceOwner } from '@/lib/workspaces/account-local';
import { useAiStore } from '@/lib/ai/store';
import { useDateRange } from '@/lib/stores/date-range';
import { BASE_PATH, apiPath } from '@/lib/routes';

export function PersonalLayout({ownerId,clerkUserId,children}:{ownerId:string|null;clerkUserId:string;children:ReactNode}){
  const {userId,isLoaded,isSignedIn}=useAuth();
  const changed=isLoaded&&(!isSignedIn||clerkUserId!==userId);
  const [storage,setStorage]=useState<PersonalStorage|null>(null);
  const [transactionStorage,setTransactionStorage]=useState<PersonalStorage|null>(null);
  useEffect(()=>{
    if(!ownerId)return;
    const next=new PersonalStorage(ownerId,'dashboard-layout',['layout','notifications'],apiPath('/api/personal-workspace'));
    const transactionNext=new PersonalStorage(ownerId,'transaction-layout',['layout'],apiPath('/api/personal-workspace'));
    setStorage(next);activatePersonalStorage(next);setLocalWorkspaceOwner(null);
    setTransactionStorage(transactionNext);connectTransactionLayoutStorage(transactionNext);
    useAiStore.setState({threads:[],activeId:null});setLocalWorkspaceOwner(ownerId);void useAiStore.persist.rehydrate();
    useDateRange.getState().setPreset('month');
    void next.load().then(()=>{if(next.getSnapshot().phase==='ready')connectLayoutStorage(next);});
    void transactionNext.load();
    const guard=(event:BeforeUnloadEvent)=>{if(next.dirty||transactionNext.dirty){event.preventDefault();event.returnValue='';}};
    const resume=(event:PageTransitionEvent)=>{if(event.persisted)location.reload();};
    window.addEventListener('beforeunload',guard);window.addEventListener('pageshow',resume);
    return()=>{window.removeEventListener('beforeunload',guard);window.removeEventListener('pageshow',resume);next.dispose();transactionNext.dispose();connectLayoutStorage(null);connectTransactionLayoutStorage(null);activatePersonalStorage(null);setLocalWorkspaceOwner(null);useAiStore.setState({threads:[],activeId:null});};
  },[ownerId]);
  useEffect(()=>{if(changed){storage?.invalidate();transactionStorage?.invalidate();connectLayoutStorage(null);connectTransactionLayoutStorage(null);setLocalWorkspaceOwner(null);useAiStore.setState({threads:[],activeId:null});}},[changed,storage,transactionStorage]);
  if(changed)return <SignInChanged/>;
  if(!isLoaded)return <p className="p-8" role="status">Verifying your FortMark account...</p>;
  if(!ownerId)return <div className="p-8">Your personal workspace is not available yet. Please reload Dashboard to finish setting up your account.</div>;
  return storage?<LayoutStatus storage={storage}>{children}</LayoutStatus>:<p className="p-8" role="status">Loading your workspace…</p>;
}
function LayoutStatus({storage,children}:{storage:PersonalStorage;children:ReactNode}){
  const state=useSyncExternalStore(storage.subscribe,storage.getSnapshot,storage.getSnapshot);
  const retry=async()=>{if(storage.dirty)await storage.flush();else{await storage.load();if(storage.getSnapshot().phase==='ready')connectLayoutStorage(storage);}};
  // Only a real identity change replaces the app. Layout and notification
  // preferences are cosmetic: while they load, or if they fail to, the app
  // runs on the defaults and says so in the banner.
  if(state.phase==='signed-out')return <SignInChanged/>;
  const loadFailed=state.phase==='error'&&!storage.dirty;
  return <>{state.phase!=='ready'&&state.phase!=='loading'&&<div role={state.phase==='saving'?'status':'alert'} className="flex flex-wrap items-center gap-3 border-b border-border bg-card px-6 py-2 text-xs"><span>{loadFailed?'Your saved layout and preferences could not be loaded, so defaults are shown.':state.message}</span>{state.phase==='error'?<button className="underline" onClick={()=>void retry()}>{loadFailed?'Retry':'Retry save'}</button>:state.phase==='conflict'?<button className="underline" onClick={()=>location.reload()}>Reload</button>:null}</div>}{children}</>;
}
/** Reloads this zone on whatever origin served it, so a preview never sends the user to Production. */
function SignInChanged(){
  return <div className="space-y-4 p-8"><p role="alert">Your sign-in changed. Reload your Dashboard to continue.</p><a href={BASE_PATH} className="block underline">Reload your Dashboard</a></div>;
}
