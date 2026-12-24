import type { Plugin } from 'esbuild';

// Query fixtures exercise production controls and layout, without claiming API persistence.
// A test sets `window.settingsFixture` for a refused save (`refusal`), a Git
// status (`git`) or a remote with agent feedback (`pullRequestFeedback`).
export const fixtures: Plugin = {
  name: 'project-settings-data',
  setup(builder) {
    const modules: Record<string, string> = {
      'fixture-project': `
        let project={id:'demo-id',slug:'demo',name:'Demo project',workingDirectory:'/workspace/projects/station',description:'A workspace for product development'};
        export const readProject=()=>project;
        export function updateProject(fields) { project={...project,...fields}; return project; }
      `,
      '@kontourai/station-sdk/client': `
        export * from './packages/sdk/src/client/index';
        import {readProject} from 'fixture-project';
        export const getProject=async()=>readProject();
        export const readProjectSettingsCapabilities=async()=>({instructions:true,views:true});
      `,
      '@kontourai/station-sdk': `
        export * from './packages/sdk/src/index';
        export const telemetry={track:()=>{}}; export const layoutCatalogErrorReason=()=>undefined;
        import {StationHttpError} from './packages/sdk/src/index';
        import {readProject,updateProject} from 'fixture-project';
        const agents=[{slug:'builder',name:'Builder'},{slug:'reviewer',name:'Reviewer'}];
        const query=data=>({data,isLoading:false,isError:false,refetch:()=>{}});
        const mutation=()=>({isPending:false,isError:false,mutate:()=>{},mutateAsync:async()=>readProject()});
        export const useUpdateProjectMutation=()=>({
          ...mutation(),
          mutateAsync:async({slug,requestScope,...fields})=>{
            const refusal=window.settingsFixture?.refusal;
            if(refusal) throw new StationHttpError(400,refusal,{persisted:false});
            return updateProject(fields);
          },
        });
        export const useDeleteProjectMutation=()=>({
          ...mutation(),
          mutateAsync:async(slug)=>{ document.documentElement.dataset.deletedProject=slug; },
        }),
          useKnowledgeBulkDeleteMutation=mutation,useKnowledgeDeleteMutation=mutation,
          useKnowledgeSaveMutation=mutation,useKnowledgeScanMutation=mutation,
          useMigratePreIndexKnowledgeMutation=mutation,useApplyProjectLayoutMutation=mutation,
          useDeleteProjectLayoutMutation=mutation,useProjectLifecycleMutation=mutation,
          useSetProjectPullRequestWatchMutation=mutation;
        export const usePatchNotificationPreferencesMutation=()=>({
          ...mutation(),mutateAsync:async({perProject})=>{
            document.documentElement.dataset.fixtureNotification=perProject['demo-id'];
          },
        });
        export const useNotificationPreferencesQuery=()=>query({perProject:{}});
        export const useGitStatusQuery=()=>query(window.settingsFixture?.git??{isRepo:true,branch:'main'});
        export const useProjectLayoutQuery=()=>query(undefined),usePluginsQuery=()=>query([]);
        export const useACPConnectionsQuery=()=>query([]),useModelPickerCatalogQuery=()=>query({agentConnections:[],modelConnections:[]});
        export const useNewChatDefaultCapability=()=>false,useRecordNewChatDefaultMutation=mutation;
        export const useKnowledgeDocContentQuery=()=>query(undefined);
        export const useBoardAvailabilityQuery=()=>query(undefined);
        export const useProjectDeletionPreviewQuery=()=>query(undefined);
        export const usePullRequestContextQuery=()=>query(window.settingsFixture?.pullRequestFeedback
          ? {available:true,provider:'github',host:'github.com',repository:{owner:'example',name:'station'},automation:{feedback:true,taskBranchDiscovery:true}}
          : {available:false,reason:'The project has no repository connection.'});
        export const useProjectIconCandidatesQuery=()=>query([]),useModelConnectionsQuery=()=>query([]),
          useEngineConnectionsQuery=()=>query([]),useAgentsQuery=()=>query(agents),
          useProjectLayoutsQuery=()=>query([{id:'code',slug:'code',name:'Coding',type:'coding'}]),
          useAvailableProjectLayoutsQuery=()=>query([]),useKnowledgeDocsQuery=()=>query([{id:'readme',filename:'README.md',chunkCount:4}]),
          useKnowledgeStatusQuery=()=>query({totalChunks:4,documentCount:1}),
          useIntegrationsQuery=()=>query([]),useKnowledgeRootsQuery=()=>query([]),
          useFeaturePreviewsQuery=()=>query([{id:'stale-project-checkout',enabled:true},{id:'project-overview',enabled:true},{id:'project-coordination',enabled:true},{id:'pull-request-agent-feedback',enabled:!!window.settingsFixture?.pullRequestFeedback}]);
        // #4518: the managed policy read every approval picker imports
        // (ManagedPolicyContext); this host has none.
        export const useManagedPolicyStatusQuery=()=>query({state:'none'});
      `,
      ConfigContext:
        'export const useConfig=()=>({defaultApprovalMode:"ask"});',
      ApiBaseContext:
        'export const useHostRequestAuthorityScope=()=>({apiBase:"http://station.test",authorityKey:"fixture",isCurrent:()=>true}); export const useApiBase=()=>({apiBase:"http://station.test"});',
      ProjectsContext: `import {readProject} from 'fixture-project'; export const useScopedProjectQuery=()=>({data:readProject(),refetch:async()=>readProject()}); export const useScopedProjectsQuery=()=>({data:[readProject()]}); export const useScopedProjectRunLocationsQuery=()=>({data:[]}); export const useScopedProjectChatDefaultsQuery=()=>({data:undefined}); export const useScopedProjectCheckoutFreshnessQuery=()=>({data:{version:'station.project-checkout-freshness/v1',status:'stale',staleBecause:['commits'],thresholds:{commits:50,days:3},branch:'main',upstream:'origin/main',behind:183,ahead:0,upstreamFetchedAt:new Date(Date.now()-2*86400000).toISOString(),updateCommand:'git -C /workspace/projects/station pull --ff-only',checkedAt:new Date().toISOString()},error:null,isFetching:false,refetch:async()=>{}});`,
      AgentsContext: 'export const useAgents=()=>[];',
      useShowSurface: 'export const useShowSurface=()=>()=>{};',
      useDevicePresentation:
        'export const useDevicePresentation=()=>({hostName:"Kontour",deviceClass:"desktop"});',
      useKeyboardShortcut: 'export const useKeyboardShortcut=()=>{};',
      PathAutocomplete: `import React from 'react';export const PathAutocomplete=({id,value,onChange,className})=><input id={id} className={className} value={value} onChange={e=>onChange(e.target.value)}/>;`,
      ModelSelector: `import React from 'react';export const ModelSelector=({value,disabled})=><input aria-label="Default model" value={value} disabled={disabled} readOnly/>;`,
      EnvironmentPicker: `import React from 'react';export const EnvironmentPicker=()=> <p>Current Station</p>;`,
      ProjectSourcesSection: `import React from 'react';export const ProjectSourcesSection=()=> <section id="section-resources" className="page-section"><h2>Sources</h2><p>Source administration is covered by its own tests.</p></section>;`,
      AccessSection: `import React from 'react';export const AccessSection=()=> <section id="section-access" className="page-section"><h2>People and access</h2></section>;`,
      ProjectSchedulesSection: `import React from 'react';export const ProjectSchedulesSection=()=> <section id="section-schedules" className="page-section"><h2>Schedules</h2><p>Project schedules are covered by their own tests.</p></section>;`,
    };
    builder.onResolve({ filter: /./ }, (args) => {
      const key =
        args.path in modules ? args.path : args.path.split('/').at(-1)!;
      return key in modules
        ? { path: key, namespace: 'settings-fixtures' }
        : undefined;
    });
    builder.onLoad(
      { filter: /.*/, namespace: 'settings-fixtures' },
      (args) => ({
        contents: modules[args.path],
        loader: 'tsx',
        resolveDir: process.cwd(),
      }),
    );
  },
};
