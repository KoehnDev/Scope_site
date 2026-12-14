(() => {
  // Archive/import cloud-sync stability patch.
  // The projects table has a database trigger that updates row.updated_at on every
  // UPDATE. That server timestamp is not the proposal edit timestamp, so using it
  // to choose between local and cloud copies can make an older cloud copy win after
  // an archive/import. Use project_data.updatedAt as the authoritative edit time.

  if (typeof normalizeProject !== 'function' || typeof ownerKey !== 'function') {
    console.warn('Archive sync fix skipped: Scope Builder core is unavailable.');
    return;
  }

  const projectEditTime = project => {
    const value = project?.updatedAt || project?.createdAt || '';
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const projectCompletenessScore = project => {
    if (!project) return 0;
    let score = 0;
    const nonEmpty = value => Boolean(String(value || '').trim());

    if (nonEmpty(project.projectName)) score += 1;
    if (nonEmpty(project.clientName)) score += 1;
    if (nonEmpty(project.projectAddress)) score += 1;
    if (nonEmpty(project.introNote)) score += 2;
    if (nonEmpty(project.clarifications)) score += 2;
    if (nonEmpty(project.exclusions)) score += 2;

    Object.values(project.divisions || {}).forEach(division => {
      const text = String(division?.text || '').trim();
      const rich = String(division?.richText || '').replace(/<[^>]*>/g, '').trim();
      if (division?.enabled && (text || rich)) score += 10;
      else if (text || rich) score += 3;
    });

    (project.alternateScopes || []).forEach(alternate => {
      const text = String(alternate?.text || '').trim();
      const rich = String(alternate?.richText || '').replace(/<[^>]*>/g, '').trim();
      if (text || rich) score += 8;
    });

    (project.priceItems || []).forEach(item => {
      if (nonEmpty(item?.name) || nonEmpty(item?.price) || nonEmpty(item?.description)) score += 5;
    });

    if ((project.kickoff?.divisions || []).length) score += 2;
    if ((project.kickoff?.quotes || []).length) score += 2;
    return score;
  };

  mergeCloudAndLocalProjects = function(localProjects, cloudRows, ownerUsername) {
    const map = new Map();
    (localProjects || []).forEach(raw => {
      const project = normalizeProject(raw, ownerUsername);
      map.set(project.id, project);
    });

    (cloudRows || []).forEach(row => {
      if (!row?.project_data) return;
      const cloud = normalizeProject({ ...row.project_data, ownerUsername }, ownerUsername);
      const local = map.get(cloud.id);
      if (!local) {
        map.set(cloud.id, cloud);
        return;
      }

      const localTime = projectEditTime(local);
      // project_data.updatedAt is the actual proposal edit timestamp. row.updated_at
      // is only a fallback for legacy rows that do not contain an internal timestamp.
      const cloudTime = projectEditTime(cloud) || (Date.parse(row.updated_at || '') || 0);
      const cloudIsNewer = cloudTime > localTime;
      const sameTimeButMoreComplete = cloudTime === localTime && projectCompletenessScore(cloud) > projectCompletenessScore(local);
      if (cloudIsNewer || sameTimeButMoreComplete) map.set(cloud.id, cloud);
    });

    return [...map.values()].sort((a, b) => projectEditTime(b) - projectEditTime(a));
  };
  window.mergeCloudAndLocalProjects = mergeCloudAndLocalProjects;

  // Ordinary editor saves are handled by the durable project journal.
  // This compatibility route remains for explicit archive/import and pre-upgrade
  // local cache recovery. Restrict reads to the supplied project IDs and require
  // acknowledgement of each actual write. Preserve the prior timestamp and
  // completeness rules, but don't overwrite a row that changes after our read.
  syncProjectsToCloudNow = async function(username, projects) {
    if (!authBackendConfigured || !authClient || !state.user || !username) return;
    const actor=state.user.id;
    const ownerId = await resolveCloudOwnerId(username);
    if (!ownerId) throw new Error(`Could not resolve the cloud owner for ${username}.`);
    const list = (projects || []).map(project => normalizeProject(cloneJson(project), username));
    if (!list.length) return;
    // Explicit operations must finish their own pending drafts before using the
    // legacy compatibility path. During initial dashboard recovery the queue
    // has not been opened for new edits yet.
    if(cloudJournal?.ready&&!cloudWorkspacePromise){
      await flushCloudProjectQueue(username,{requireConfirmed:true});
    }
    for(let offset=0;offset<list.length;offset+=30){
      if(state.user?.id!==actor)throw new Error('Account changed during cloud synchronization.');
      const batch=list.slice(offset,offset+30);
      const {data:existingRows,error:readError}=await authClient.from('projects')
        .select('id,project_data,updated_at').eq('owner_id',ownerId).in('id',batch.map(p=>p.id));
      if(readError)throw readError;
      const existingById=new Map((existingRows||[]).map(row=>[row.id,row]));
      for(const project of batch){
        if(state.user?.id!==actor)throw new Error('Account changed during cloud synchronization.');
        if(cloudJournal?.forProject(username,project.id).length){
          throw new Error('A retained project draft must be resolved before legacy synchronization.');
        }
        const existing=existingById.get(project.id);
        const cloud=existing?.project_data?normalizeProject(cloneJson(existing.project_data),username):null;
        if(cloud&&ScopeProjectJournal.stable(cloud)===ScopeProjectJournal.stable(project)){
          recordCloudProjectConfirmation(username,project,existing.updated_at);continue;
        }
        const localTime=projectEditTime(project),cloudTime=projectEditTime(cloud);
        if(cloud&&!(localTime>cloudTime||(localTime===cloudTime&&projectCompletenessScore(project)>projectCompletenessScore(cloud)))){
          // Do not acknowledge an older/different local record as saved.
          continue;
        }
        const row=cloudProjectRow(project,ownerId,username);
        let result;
        if(existing){
          const {id,owner_id,...patch}=row;
          result=await authClient.from('projects').update(patch).eq('owner_id',ownerId).eq('id',id).eq('updated_at',existing.updated_at).select('id,updated_at');
        }else result=await authClient.from('projects').insert(row).select('id,updated_at');
        if(result.error)throw result.error;
        const saved=result.data?.find(r=>r.id===project.id&&r.updated_at);
        if(!saved)throw new Error('Cloud version changed during synchronization. Refresh Projects before retrying.');
        recordCloudProjectConfirmation(username,project,saved.updated_at);
      }
    }
  };
  window.syncProjectsToCloudNow = syncProjectsToCloudNow;

  async function cloudFamilyRows(ownerUsername, familyId) {
    if (!authBackendConfigured || !authClient || !state.user) return [];
    const ownerId = await resolveCloudOwnerId(ownerUsername);
    if (!ownerId) throw new Error('The archive owner could not be verified.');
    const { data, error } = await authClient
      .from('projects')
      .select('id,family_id,owner_id,project_data,updated_at')
      .eq('owner_id', ownerId)
      .eq('family_id', familyId);
    if (error) throw error;
    return data || [];
  }

  async function verifyCloudImport(ownerUsername, familyId, expectedProjects) {
    if (!authBackendConfigured || !authClient || !state.user) return;
    const rows = await cloudFamilyRows(ownerUsername, familyId);
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const expected of expectedProjects) {
      const row = byId.get(expected.id);
      if (!row?.project_data) throw new Error(`Cloud restore verification failed for ${expected.projectName || 'project'}.`);
      const cloud = normalizeProject({ ...cloneJson(row.project_data), ownerUsername }, ownerUsername);
      const desired=normalizeProject({...cloneJson(expected),ownerUsername},ownerUsername);
      if(ScopeProjectJournal.stable(cloud)!==ScopeProjectJournal.stable(desired)){
        throw new Error(`Cloud restore verification found a different copy of ${expected.projectName || 'project'}. Keep the original archive and retry.`);
      }
    }
    return rows;
  }

  importKoehnProjectArchive = async function(file) {
    if (!file || cloudArchiveImportBusy) return;
    if(!cloudProjectEditingReady(state.user?.username))return;
    const actor=state.user.id;
    cloudArchiveImportBusy=true;renderCloudSaveStatus();
    try {
      // Wait only for the request already running. Unrelated retained drafts
      // are not a reason to prevent a deliberate archive import.
      if(cloudJournal.flushing)await cloudJournal.flushing;
      await cloudJournal.io;
      if(state.user?.id!==actor)throw new Error('Account changed during archive import.');
      const payload = await readKoehnArchiveFile(file);
      const originalOwner = String(payload.ownerUsername || '');
      let targetOwner = state.user.username;
      if (isAdmin() && originalOwner && getUserRecord(originalOwner)?.authProvider==='supabase') targetOwner = originalOwner;
      if(!payload.projects.length)throw new Error('This archive contains no project records.');
      const familyId=String(payload.familyId||payload.projects[0]?.familyId||payload.projects[0]?.id||'');
      if(!familyId)throw new Error('Archive has no project family ID.');
      // IDs are globally unique, not scoped to an estimator. For an admin,
      // verify ownership of every existing revision directly from Supabase,
      // regardless of the older archive's owner label.
      const archiveIds=payload.projects.map(p=>String(p?.id||'')).filter(Boolean);
      if(archiveIds.length!==payload.projects.length)throw new Error('Archive contains a revision without an ID.');
      const identityRows=[];
      for(let offset=0;offset<archiveIds.length;offset+=30){
        const {data,error}=await authClient.from('projects').select('id,family_id,owner_id').in('id',archiveIds.slice(offset,offset+30));
        if(error)throw error;identityRows.push(...(data||[]));
      }
      const ownerIds=new Set(identityRows.map(r=>r.owner_id));
      if(ownerIds.size>1||identityRows.some(r=>String(r.family_id||r.id)!==familyId))throw new Error('Archive IDs match different cloud project families or owners. Nothing was restored.');
      if(ownerIds.size===1){
        const actualId=[...ownerIds][0],intendedId=await resolveCloudOwnerId(targetOwner);
        if(actualId!==intendedId){
          if(!isAdmin())throw new Error('This archive belongs to a different cloud owner. Ask an administrator to restore it.');
          const actual=getAllUsers().find(u=>u.id===actualId&&u.authProvider==='supabase');
          if(!actual)throw new Error('Existing project owner could not be verified. Refresh Projects before importing.');
          if(!confirm('This archive matches a project owned by '+actual.username+'. Restore it to that existing owner? Ownership will not change. You can open it from All User Proposals.'))return;
          targetOwner=actual.username;
        }
      }
      const restoredAt=nowIso();
      const incoming=payload.projects.map(raw=>{
        if(!raw?.id)throw new Error('Archive contains a project revision without an ID.');
        if(raw.familyId&&String(raw.familyId)!==familyId)throw new Error('Archive contains inconsistent project family IDs.');
        return normalizeProject({...cloneJson(raw),familyId,ownerUsername:targetOwner,archived:false,
          archivedAt:null,archivedBy:null,archiveTombstone:false,archiveRestoredAt:restoredAt,
          updatedAt:restoredAt},targetOwner);
      });
      const incomingIds=new Set(incoming.map(p=>String(p.id)));
      if(incomingIds.size!==incoming.length)throw new Error('Archive contains duplicate revision IDs.');
      const ownerId=await resolveCloudOwnerId(targetOwner);
      if(!ownerId)throw new Error('Archive owner could not be verified.');
      // An explicit import must obtain the current server row/version, even
      // if the same ID has an old, conflicted, or missing local baseline.
      const rows=await cloudFamilyRows(targetOwner,familyId);
      if(state.user?.id!==actor)throw new Error('Account changed during archive import.');
      const local=getProjectsForUser(targetOwner,{includeDeleted:true});
      // An earlier failed import may have queued this same globally unique
      // ID under the wrong owner. Preserve those drafts too, but do not
      // replay them over the confirmed original owner's project.
      const priorDrafts=cloudJournal.entries().filter(d=>incomingIds.has(String(d.project.id))&&(isAdmin()||ownerKey(d.owner)===ownerKey(targetOwner))).map(cloneJson);
      const different=priorDrafts.filter(d=>!incoming.some(p=>cloudJournal.archiveDraftMatches(targetOwner,p,d)));
      const existing=rows.length||local.some(p=>(p.familyId||p.id)===familyId)||priorDrafts.length;
      if(existing){
        let message='This archive matches an existing project or retained draft. Restore the archived versions using the latest verified cloud records? Existing revisions not included in the archive will be preserved.';
        if(different.length)message+='\n\n'+different.length+' different local draft(s) will be kept as downloadable recovery copies after the archive is confirmed. They will not be uploaded over the restored project.';
        if(!confirm(message))return;
      }

      (payload.termsAndConditions || []).forEach(term => {
        if (term?.id && !getDisclaimers().some(disclaimer => disclaimer.id === term.id)) {
          const allTerms = getDisclaimers();allTerms.push(term);saveDisclaimers(allTerms);
        }
      });
      // The user-selected file, not the ordinary autosave journal, is the
      // durable recovery source for this operation. Conditional server writes
      // protect changes made since the fresh read above.
      await cloudJournal.restoreArchiveRecords(targetOwner,incoming,rows);
      const confirmedRows=await verifyCloudImport(targetOwner,familyId,incoming);
      // Restore only the archive's attachments. Unrelated queued project
      // conflicts must not block their upload; the family is confirmed above.
      for(const asset of payload.assets||[]){
        if(!asset?.key||!asset?.data)continue;
        const record={key:asset.key,familyId:asset.familyId||familyId,quoteId:asset.quoteId,
          divisionId:asset.divisionId,assetType:asset.assetType,pageIndex:asset.pageIndex,
          name:asset.name,mime:asset.mime||'image/webp',blob:base64ToBlob(asset.data,asset.mime||'image/webp'),
          width:asset.width,height:asset.height,createdAt:asset.createdAt||nowIso()};
        if(String(record.familyId)!==familyId)throw new Error('Archive contains an attachment belonging to a different project family.');
        await putQuoteAssetLocal(record);
        const uploaded=await uploadQuoteAssetToCloud(record,{skipProjectSync:true,archiveOwner:targetOwner});
        if(!uploaded)throw new Error('An archive attachment was not confirmed by Supabase. Keep the original archive and retry.');
      }
      if(state.user?.id!==actor)throw new Error('Account changed during archive import.');
      // Verify again after uploads; do not clear the retained draft before
      // both project records and the archived attachments have succeeded.
      const finalRows=await verifyCloudImport(targetOwner,familyId,incoming);
      await cloudJournal.completeArchiveRestore(targetOwner,incoming,priorDrafts);
      const data=readDataStore(),key=ownerKey(targetOwner);
      const other=(data.projects[key]||[]).filter(p=>(p.familyId||p.id)!==familyId);
      const confirmed=(finalRows||confirmedRows).map(row=>{
        const project=normalizeProject({...cloneJson(row.project_data),ownerUsername:targetOwner},targetOwner);
        recordCloudProjectConfirmation(targetOwner,project,row.updated_at);
        return project;
      });
      // Preserve cloud revisions that the older file did not contain and
      // never delete unrelated projects or queued drafts.
      data.projects[key]=cloudJournal.overlay(targetOwner,[...confirmed,...other]);
      cloudJournal.remember(targetOwner,data.projects[key]);
      if(isAdmin()){
        // Remove wrong-owner cached duplicates of the same global IDs only
        // after the correct owner's rows and attachments are confirmed.
        for(const [otherOwner,projects] of Object.entries(data.projects||{})){
          if(otherOwner===key)continue;
          const wrong=(projects||[]).filter(p=>incomingIds.has(String(p.id)));
          if(!wrong.length)continue;
          for(const p of wrong)cloudJournal.forgetFamily(otherOwner,p.familyId||p.id,[p]);
          data.projects[otherOwner]=(projects||[]).filter(p=>!incomingIds.has(String(p.id)));
          cloudJournal.remember(otherOwner,data.projects[otherOwner]);
        }
      }
      writeDataStore(data);
      const otherOwner=ownerKey(targetOwner)!==ownerKey(state.user.username);
      state.dashboardMode=otherOwner?'admin':'active';
      if(otherOwner){const filter=document.getElementById('adminUserFilter');if(filter)filter.value=targetOwner;state.adminUserFilter=targetOwner;}
      refreshDashboardNav();renderProjects();
      toast('Imported '+(payload.projectName||'project')+' — project records and archive uploads confirmed.'+(otherOwner?' Open it under All User Proposals.':''));
    }catch(error){
      console.error('Project archive import failed.',error);
      toast(error?.message||'Could not import that .koehn archive. Keep the original file.');
    }finally{
      cloudArchiveImportBusy=false;renderCloudSaveStatus();
      if(state.user?.id===actor&&cloudJournal?.ready){
        for(const owner of new Set(cloudJournal.entries().map(d=>d.owner)))scheduleCloudProjectSync(owner);
      }
    }
  };
  window.importKoehnProjectArchive = importKoehnProjectArchive;

  archiveFamilyToKoehn = async function(familyId, ownerUsername) {
    if (ownerKey(ownerUsername) !== ownerKey(state.user.username) && !isAdmin()) {
      return toast('You can only archive your own projects.');
    }

    if(!cloudProjectEditingReady(ownerUsername))return;
    try{if(cloudJournal?.ready)await flushCloudProjectQueue(ownerUsername,{requireConfirmed:true});}
    catch(error){return toast(error.message||'Project saves pending; archive paused.');}
    let all = getProjectsForUser(ownerUsername, { includeDeleted: true });
    let family = all.filter(project => (project.familyId || project.id) === familyId&&!project.archived);
    if (!family.length) return toast('Project not found.');

    // Obtain current authoritative records. Fail closed if the family cannot
    // be verified; never export a stale copy and then hide newer work.
    let rows;
    try{
      rows=await cloudFamilyRows(ownerUsername,familyId);
      family=rows.filter(row=>row.project_data&&!row.project_data.archived)
        .map(row=>normalizeProject({...cloneJson(row.project_data),ownerUsername},ownerUsername));
      if(!family.length)return toast('Project is already archived or no longer available.');
    }catch(error){return toast(error.message||'Cloud project could not be verified. Archive paused.');}

    const latest = [...family].sort((a, b) => (b.version || 0) - (a.version || 0))[0];
    const ok = confirm(`Archive ${latest.projectName || 'this project'}?\n\nA .koehn archive file will download. The project will be hidden from the active workspace while its archive markers and attachments remain protected in Supabase. Import the file to restore it.`);
    if (!ok) return;

    const menuBtn = $(`[data-archive-family="${CSS.escape(familyId)}"]`);
    if (menuBtn) menuBtn.disabled = true;

    try {
      const allAssets = await getFamilyQuoteAssets(familyId);
      const referencedKeys = new Set();
      for(const version of family){
        (version.kickoff?.quotes||[]).forEach(quote=>(quote.pages||[]).forEach(key=>referencedKeys.add(key)));
        (version.kickoff?.divisions||[]).forEach(division=>kickoffImageKeysFromHtml(division.notesHtml||'').forEach(key=>referencedKeys.add(key)));
      }
      const assets = allAssets.filter(asset => referencedKeys.has(asset.key));
      const foundKeys=new Set(assets.filter(asset=>asset.blob).map(asset=>asset.key));
      if([...referencedKeys].some(key=>!foundKeys.has(key)))throw new Error('Archive paused: one or more referenced attachments could not be downloaded. No cloud project data was removed.');
      const packedAssets = [];

      for (const asset of assets) {
        packedAssets.push({
          key: asset.key,
          familyId: asset.familyId,
          quoteId: asset.quoteId,
          divisionId: asset.divisionId,
          assetType: asset.assetType,
          pageIndex: asset.pageIndex,
          name: asset.name,
          mime: asset.mime,
          width: asset.width,
          height: asset.height,
          createdAt: asset.createdAt,
          data: await blobToBase64(asset.blob)
        });
      }

      const terms = [...new Set(family.map(project => project.disclaimerId).filter(Boolean))]
        .map(id => getDisclaimer(id))
        .filter(Boolean);
      const payload = {
        schema: 'koehn-project-archive',
        version: 3,
        createdAt: nowIso(),
        ownerUsername,
        projectName: latest.projectName || 'Project',
        familyId,
        projects: family,
        termsAndConditions: terms,
        assets: packedAssets,
        assetPolicy: {
          sourcePdfsRetained: false,
          quoteStorage: 'compressed-page-snapshots',
          divisionImages: 'compressed-inline-images'
        }
      };

      const archiveBlob = await gzipJsonBlob(payload);
      const fileName = `${safeFilePart(latest.projectNumber || latest.projectName || 'Project')}_${safeFilePart(latest.projectName || 'Archive')}.koehn`;
      downloadBlob(archiveBlob, fileName);

      // Keep durable cloud tombstones and attachments. The same version
      // check used by ordinary saves protects edits made during packaging.
      const archivedAt=nowIso();
      const tombstones=family.map(project=>normalizeProject({...cloneJson(project),
        archived:true,archivedAt,archivedBy:state.user.username,archiveTombstone:true,
        archiveRestoredAt:null,accepted:false,acceptedAt:null,updatedAt:archivedAt
      },ownerUsername));
      await cloudJournal.restoreArchiveRecords(ownerUsername,tombstones,rows);
      const confirmedRows=await verifyCloudImport(ownerUsername,familyId,tombstones);
      const data=readDataStore(),key=ownerKey(ownerUsername);
      const other=(data.projects[key]||[]).filter(p=>(p.familyId||p.id)!==familyId);
      const confirmed=confirmedRows.map(row=>{
        const project=normalizeProject({...cloneJson(row.project_data),ownerUsername},ownerUsername);
        recordCloudProjectConfirmation(ownerUsername,project,row.updated_at);return project;
      });
      data.projects[key]=cloudJournal.overlay(ownerUsername,[...confirmed,...other]);
      cloudJournal.remember(ownerUsername,data.projects[key]);writeDataStore(data);

      refreshDashboardNav();
      renderProjects();
      toast(`Archived to ${fileName}. Cloud archive marker confirmed.`);
    } catch (error) {
      console.error('Project archive failed.', error);
      toast(error?.message || 'Could not create the project archive.');
    } finally {
      if (menuBtn) menuBtn.disabled = false;
    }
  };
  window.archiveFamilyToKoehn = archiveFamilyToKoehn;

  console.info('Scope Builder archive/import sync fix loaded.');
})();
