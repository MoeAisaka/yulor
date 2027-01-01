import type { McpRelayPolicy } from './types';
import { classifyRelayTool } from './relayPolicy';

// Wire names are case-sensitive. Keep legacy spellings explicit. Neither a tool
// description, readOnlyHint nor an administrator's wildcard can add a grant here.
// Sources: 3d66-data-query tool declarations, specialistRuntime's audited tools,
// catalog.ts, the Alibaba Cloud DevOps/DataWorks server inventories, Figma's
// Tools and prompts, Figma Console tools, and the DingTalk catalog fixtures.
const mysql = new Set([
    'search_schema', 'read_schema', 'read_knowledge_base', 'recall_memory', 'run_sql', '3d66_query_data',
    'analyze_result', 'generate_chart', 'generate_viz_page', 'export_excel',
]);
// No upstream job or history is bound to both this group and this speaker.
// Only expose standalone calls, even when the relay uses a host account.
const xiaoliu = new Set(['inspect_schema', 'run_readonly_sql', 'ask_data']);
const dataworks = new Set([
    'sql_list_tables', 'sql_describe_table', 'sql_get_audit_trail', 'sql_query', 'sql_explain',
    'estimate_sql_cost', 'search_verified_sql', 'query_sql', 'run_readonly_sql', 'execute_readonly_sql',
    'run_sql', 'dataworks_run_sql', 'dataworks_get_table', 'list_tables', 'get_table', 'describe_table',
    'search_tables', 'inspect_schema', 'get_table_schema',
    'GetMetaTableBasicInfo', 'GetMetaTableColumn', 'GetMetaTablePartition', 'GetMetaTableList',
    'ListInstances', 'GetInstance', 'GetInstanceLog', 'ListFiles', 'GetFile',
]);
// Reviewed query operations from https://dataworks.data.aliyun.com/pop-mcp-tools.
// Static snapshot only. Never trust new tool names returned by a live server.
const dataworksApi = new Set([
    'GetAlertMessage', 'GetAlertRule', 'GetCatalog', 'GetColumn', 'GetCreateWorkflowInstancesResult',
    'GetDIJob', 'GetDIJobLog', 'GetDataQualityEvaluationTask', 'GetDataQualityEvaluationTaskInstance',
    'GetDataQualityRule', 'GetDataQualityRuleTemplate', 'GetDataServiceApi', 'GetDataServiceApiTest',
    'GetDataServicePublishedApi', 'GetDataSource', 'GetDatabase', 'GetFunction', 'GetJobStatus',
    'GetLineageRelationship', 'GetMetaCollection', 'GetNetwork', 'GetNode', 'GetPartition',
    'GetPermissionApplyOrderDetail', 'GetPipelineRun', 'GetProject', 'GetProjectMember', 'GetProjectRole',
    'GetRemind', 'GetResource', 'GetResourceGroup', 'GetRoute', 'GetSchema', 'GetTable', 'GetTask',
    'GetTaskInstance', 'GetTaskInstanceLog', 'GetTopic', 'GetTopicInfluence', 'GetWorkflow',
    'GetWorkflowDefinition', 'GetWorkflowInstance', 'ListAlertMessages', 'ListAlertRules', 'ListCatalogs',
    'ListColumns', 'ListCrawlerTypes', 'ListDIAlarmRules', 'ListDIJobEvents', 'ListDIJobMetrics',
    'ListDIJobRunDetails', 'ListDIJobs', 'ListDataAssetTags', 'ListDataQualityEvaluationTaskInstances',
    'ListDataQualityEvaluationTasks', 'ListDataQualityResults', 'ListDataQualityRuleTemplates',
    'ListDataQualityRules', 'ListDataServiceApis', 'ListDataServicePublishedApis', 'ListDataSourceSharedRules',
    'ListDataSources', 'ListDatabases', 'ListDownstreamTaskInstances', 'ListDownstreamTasks',
    'ListEntitiesInMetaCollection', 'ListFunctions', 'ListLineageRelationships', 'ListLineages',
    'ListMetaCollections', 'ListNetworks', 'ListNodeDependencies', 'ListNodes', 'ListPartitions',
    'ListPermissionApplyOrders', 'ListPipelineRuns', 'ListProjectMembers', 'ListProjectRoles', 'ListProjects',
    'ListResourceGroups', 'ListResources', 'ListRoutes', 'ListSchemas', 'ListTables', 'ListTaskInstanceOperationLogs',
    'ListTaskInstances', 'ListTaskOperationLogs', 'ListTasks', 'ListTopics', 'ListUpstreamTaskInstances',
    'ListUpstreamTasks', 'ListWorkflowDefinitions', 'ListWorkflowInstances', 'ListWorkflows',
]);
const yunxiao = new Set([
    'get_current_organization_Info', 'get_current_organization_info', 'get_user_organizations', 'get_current_user',
    'list_organization_departments', 'list_organization_members',
    'get_organization_role', 'get_organization_departments', 'get_organization_department_info',
    'get_organization_department_ancestors', 'get_organization_members', 'get_organization_member_info',
    'get_organization_member_info_by_user_id', 'search_organization_members', 'list_organization_roles',
    'get_branch', 'list_branches', 'get_file_blobs', 'list_files', 'get_change_request',
    'list_change_request_patch_sets', 'list_change_request', 'list_change_requests', 'list_change_request_comments', 'compare', 'get_compare',
    'get_repository', 'list_repositories', 'list_commits', 'get_commit', 'get_commit_diff',
    'list_merge_requests', 'get_merge_request', 'search_merge_requests',
    'get_project', 'search_projects', 'list_projects', 'get_sprint', 'list_sprints', 'search_programs',
    'list_program_versions', 'list_versions', 'get_work_item', 'get_workitem', 'getWorkItem',
    'yunxiao_list_workitems', 'list_workitems', 'search_workitems', 'get_work_item_types',
    'list_all_work_item_types', 'list_work_item_types', 'get_work_item_type', 'list_work_item_relation_work_item_types',
    'list_workitem_relation_records', 'get_work_item_type_field_config', 'get_work_item_workflow',
    'list_work_item_comments', 'list_workitem_attachments', 'get_workitem_file', 'list_workitem_activities',
    'list_current_user_effort_records', 'list_effort_records', 'list_estimated_efforts',
    'get_pipeline', 'list_pipelines', 'smart_list_pipelines', 'get_latest_pipeline_run', 'get_pipeline_run',
    'list_pipeline_runs', 'list_pipeline_jobs_by_category', 'list_pipeline_job_historys', 'get_pipeline_job_run_log',
    'get_pipeline_job_steps', 'get_pipeline_job_step_log', 'get_pipeline_job_step_log_url', 'list_resource_members',
    'list_tag_groups', 'get_tag_group', 'get_vm_deploy_order', 'get_vm_deploy_machine_log',
    'list_change_order_versions', 'get_change_order', 'list_change_order_job_logs', 'find_task_operation_log',
    'list_change_orders_by_origin', 'get_appstack_change_request_audit_items', 'list_appstack_change_request_work_items',
    'list_appstack_change_requests', 'list_attached_change_requests', 'list_applications', 'list_application_sources',
    'get_application', 'get_latest_orchestration',
    'list_app_orchestration', 'get_app_orchestration', 'search_app_templates', 'search_app_tags',
    'get_machine_deploy_log', 'list_app_release_workflows', 'list_app_release_workflow_briefs',
    'list_system_release_workflows', 'get_app_release_workflow_stage', 'list_app_release_stage_briefs',
    'list_app_release_stage_runs', 'list_app_release_stage_metadata', 'get_app_release_stage_pipeline_run',
    'get_app_release_stage_job_log', 'list_package_repositories', 'list_artifacts', 'get_artifact',
    'list_testcase_directories', 'get_testcase_field_config', 'search_testcases', 'get_testcase',
    'list_test_plans', 'get_test_result_list', 'get_test_plan_progress', 'list_test_plan_result_directories',
    'list_test_repo_tags', 'list_test_repos', 'list_testcase_comments', 'list_test_plan_testcase_comments',
    'list_workitem_testcase_relations',
]);
const figjam = new Set([
    'get_figjam', 'figjam_get_board_contents', 'figjam_get_connections', 'figjam_get_nodes', 'figjam_read_diagram',
]);
// deploy/lmc/figma-rest-mcp/server/tools-schema.mjs
const figmaRest = new Set([
    'figma_get_me', 'figma_get_file', 'figma_get_nodes', 'figma_search_nodes', 'figma_export_images',
    'figma_get_styles', 'figma_get_components', 'figma_get_comments', 'figma_get_versions', 'figma_list_project_files',
]);
const figma = new Set([
    ...figjam, 'get_design_context', 'get_variable_defs', 'get_metadata', 'get_screenshot', 'whoami',
    'get_code_connect_map', 'get_code_connect_suggestions', 'get_context_for_code_connect', 'get_comments',
    'get_generative_plugin', 'get_libraries', 'get_motion_context', 'get_shader', 'list_file_shaders',
    'list_generative_plugins', 'list_shaders', 'search_design_system',
    ...figmaRest, 'figma_export_node_as_image',
    'figma_get_status', 'figma_list_open_files', 'figma_diagnose', 'figma_get_console_logs', 'figma_watch_console',
    'figma_take_screenshot', 'figma_capture_screenshot', 'figma_get_selection', 'figma_get_design_changes',
    'figma_export_tokens', 'figma_audit_adherence', 'figma_audit_code_adherence', 'figma_check_library_parity',
    'figma_ds_analyze', 'figma_ds_extract_tokens', 'figma_ds_extract_component', 'figma_ds_verify', 'figma_ds_status',
    'figma_get_variables', 'figma_get_component', 'figma_get_component_for_development',
    'figma_get_component_for_development_deep', 'figma_analyze_component_set', 'figma_get_component_image',
    'figma_get_file_data', 'figma_get_file_for_plugin', 'figma_search_components', 'figma_get_library_components',
    'figma_get_library_component_by_key', 'figma_get_library_variables', 'figma_get_component_details',
    'figma_get_slots', 'figma_get_animations', 'figma_get_code_layers', 'figma_list_shaders',
    'figma_get_design_system_kit', 'figma_audit_design_system_report', 'figma_get_design_system_summary',
    'figma_get_token_values', 'figma_check_design_parity', 'figma_get_code_connect_map', 'figma_audit_code_connect',
    'figma_get_annotations', 'figma_get_annotation_categories', 'figma_lint_design',
    'figma_audit_component_accessibility', 'figma_get_file_versions', 'figma_get_file_at_version',
    'figma_diff_versions', 'figma_get_changes_since_version', 'figma_blame_node', 'figma_find_usages',
    'figma_get_library_analytics', 'figma_list_slides', 'figma_get_slide_content', 'figma_get_slide_grid',
    'figma_get_slide_transition', 'figma_get_focused_slide', 'figma_get_text_styles', 'figma_browse_tokens',
    'figma_audit_design_system',
]);
// deploy/lmc/figma-bridge/server/tools-schema.mjs: join_channel changes session state.
const bridge = new Set([
    'list_channels', 'get_document_info', 'get_selection', 'get_node_info', 'get_nodes_info',
    'get_local_components', 'get_styles', 'scan_text_nodes', 'export_node_as_image',
]);

// DingTalk-Real-AI/dingtalk-workspace-cli @ 0bce0693, internal/helpers and
// internal/shortcut, plus the catalog's older wire spellings. Do not include
// upload/download grants, invitation links, private chat or admin roster exports.
const dingTalk = new Map<string, ReadonlySet<string>>([
    ['dingtalk-docs', new Set([
        'get_doc', 'read_doc', 'read_document', 'get_document', 'get_document_info', 'get_document_content',
        'getDocumentContent', 'getDocument', 'search_documents', 'searchDocuments', 'list_accessible_documents',
        'get_root_node_of_my_document', 'query_space_node', 'search_space_file', 'list_nodes', 'list_document_blocks',
        'get_document_block', 'list_documents', 'list_folders',
        'get_document_style', 'list_comments', 'list_doc_templates', 'search_doc_templates',
        'list_doc_versions',
    ])],
    ['dingtalk-sheets', new Set([
        'get_all_sheets', 'get_sheet', 'list_sheets', 'listSheets', 'getSheet', 'get_range', 'getRange',
        'get_range_as_csv', 'find_cells', 'get_sheet_info', 'get_spreadsheet', 'get_sheet_data', 'read_range',
        'get_filter', 'list_filters', 'get_cell', 'get_formula', 'table_get', 'verify_formula',
        'get_cell_infos', 'list_float_charts', 'list_sheet_comments', 'get_cond_format', 'get_dropdown_lists',
        'get_filter_views', 'get_float_image', 'list_float_images', 'list_pivot_tables', 'get_sheet_changeset',
        'get_sheet_revision', 'list_sheet_templates', 'search_sheet_templates', 'list_doc_versions',
    ])],
    ['dingtalk-ai-table', new Set([
        'search_accessible_ai_tables', 'get_root_node_of_my_document', 'list_base_tables', 'list_base_field',
        'list_base_fields', 'search_base_record', 'get_base_record', 'list_base_records', 'list_base_views',
        'list_bases', 'get_base', 'list_tables', 'get_table', 'list_fields', 'list_views', 'list_records',
        'search_records', 'query_records', 'get_record', 'list_dashboards', 'get_dashboard',
        'listTables', 'listFields', 'listViews', 'listRecords', 'searchRecords', 'getRecord', 'queryRecords',
        'get_base_primary_doc_id', 'get_cell_doc', 'get_cell_height_of_view', 'get_chart', 'get_dashboard_config_example',
        'get_dashboard_widgets_example', 'get_dashboard_widget_templates', 'get_datasource_fields', 'get_datasource_sync_status',
        'get_fields', 'get_flow_record_list', 'get_frozen_columns_of_view', 'get_hidden_fields_of_view', 'get_role',
        'get_tables', 'get_view_lock_status', 'get_views', 'get_workflow', 'get_workflow_dsl_docs', 'list_comments',
        'list_datasource_sources', 'list_empty_sections', 'list_form_fields', 'list_form_views', 'list_my_form_submissions',
        'list_nsheet_nodes', 'list_roles', 'list_workflows', 'query_empty_records', 'query_record_history', 'query_record_ids',
        'query_records_stats', 'query_stats', 'query_user_roles', 'search_bases', 'search_field_options', 'search_templates',
        'get_ai_field_task_status', 'get_app', 'get_app_page', 'get_app_widget', 'list_app_pages', 'list_page_widgets',
        'list_field_groups', 'list_ai_pages', 'read_ai_page', 'search_entities',
        'otable_ask', 'otable_pg_list_tables', 'otable_pg_describe_table',
    ])],
    ['dingtalk-todo', new Set([
        'get_user_todos_in_current_org', 'list_user_todo_tasks', 'list_todo_tasks', 'get_todo_task', 'search_todo_tasks',
        'listTodoTasks', 'getTodoTask', 'listUserTodoTasks',
        'get_todo_detail', 'get_user_todos', 'list_sub_tasks', 'list_todo_attachment', 'list_todo_comment', 'list_todo_tags',
    ])],
    ['dingtalk-calendar', new Set([
        'get_calendar', 'list_calendars', 'get_event', 'list_events', 'get_calendar_event', 'list_calendar_events',
        'query_calendar_events', 'queryCalendarEvents', 'listCalendarEvents', 'getCalendarEvent', 'listCalendars',
        'get_free_busy', 'query_free_busy',
        'get_calendar_detail', 'get_calendar_participants', 'list_event_instances', 'list_meeting_room_groups',
        'list_suggested_event_times', 'query_available_meeting_room', 'query_busy_status', 'search_calendar', 'search_rooms',
    ])],
    ['dingtalk-contacts', new Set([
        'get_org_structure', 'get_user_list', 'get_user_detail', 'batch_get_user', 'batch_get_dept_user',
        'search_contacts', 'searchContacts', 'search_user', 'search_users', 'get_user', 'get_department',
        'list_departments', 'list_department_users', 'getUser', 'listDepartments',
        'get_current_user_profile', 'get_dept_info_by_dept_id', 'get_dept_members_by_deptId',
        'get_label_members_by_labelId', 'get_org_labels', 'get_sub_depts_by_dept_id', 'get_user_info_by_user_ids',
        'search_contact_by_key_word', 'search_dept_by_keyword', 'search_label_by_name',
    ])],
    ['dingtalk-oa-approval', new Set([
        'get_processInstance_detail', 'get_processInstances', 'get_done_tasks', 'get_submitted_instances',
        'get_noticed_instances', 'get_process_instance', 'list_process_instances', 'get_approval_instance',
        'list_approval_instances', 'list_pending_approvals', 'getApprovalInstance', 'listApprovalInstances',
        'getProcessInstance', 'listProcessInstanceIds',
        'get_processInstance_records', 'get_process_schema', 'get_template_detail', 'get_todo_tasks',
        'list_initiated_instances', 'list_pending_tasks', 'list_user_visible_process', 'search_form',
    ])],
    ['dingtalk-report', new Set([
        'get_report', 'list_reports', 'search_reports', 'list_report_templates', 'get_report_template',
        'getReport', 'listReports', 'listReportTemplates',
        'get_available_report_templates', 'get_received_report_list', 'get_report_entry_details',
        'get_report_statistics_by_id', 'get_scheduled_reports', 'get_send_report_list', 'get_template_details_by_name',
    ])],
    ['dingtalk-group-chat', new Set([
        'get_group_chat', 'list_group_chats', 'search_group_chats', 'list_group_members', 'list_group_messages',
        'getGroupChat', 'listGroupChats', 'listGroupMembers', 'get_chat', 'list_chats', 'search_chats',
        'get_conv_info_by_group_id', 'get_group_members', 'get_group_mute_config', 'get_group_notice',
        'list_custom_group_roles', 'list_group_bots', 'list_group_member_by_ids', 'list_group_notices',
        'list_my_groups_pagination', 'list_owned_or_admin_groups', 'search_common_groups', 'search_groups',
        'search_groups_by_keyword', 'query_custom_user_roles',
    ])],
    // Some deployments only expose send tools. An empty intersection is intentional.
    ['dingtalk-robot-msg', new Set([
        'get_robot_message', 'get_robot_message_status', 'getRobotMessage', 'getRobotMessageStatus',
        'query_message_send_status', 'query_msg_read_status', 'search_bots', 'search_my_robots',
    ])],
]);

const team = new Map<string, ReadonlySet<string>>([
    ['xiaoliu-data-query', xiaoliu], ['figma-corp-readonly', figmaRest], ['dataworks-lan', dataworks],
    ['3d66-mysql-data-query', mysql], ['dataworks-lan-readonly', dataworks], ['dataworks', new Set([...dataworks, ...dataworksApi])],
    ['aliyun-dataworks', dataworksApi], ['yunxiao', yunxiao], ['figma', figma], ['team-figma', figma],
    ['figma-console', figma], ['figjam', figjam], ['figma-bridge', bridge], ['yulor-figma-bridge', bridge],
    ['figma-rest', figmaRest], ['figma-rest-mcp', figmaRest], ['yulor-figma-rest-mcp', figmaRest],
]);

// The built-in memory mount has its own shared-space and tool restrictions.
// Never publish it as a team relay or substitute a host's memory for the speaker's.
const memory = new Set([
    'memory_search', 'get_memory_by_id', 'read_context_bundle', 'check_claims', 'find_skills',
    'artifact_search', 'artifact_read', 'memory_neighbors', 'memory_identity_read', 'memory_evolves_chain',
    'memory_relation_list', 'artifact_list', 'artifact_search_chunks', 'entity_aliases', 'entity_search',
    'explore_graph', 'graph_stats', 'ontology_read', 'thread_fetch_messages', 'thread_search',
    'visibility_reason', 'mem_fs',
]);

export function isGroupRelayService(scope: string, itemId: string, serverName: string): boolean {
    return scope === 'builtin' ? itemId === serverName && dingTalk.has(serverName)
        : scope === 'team' && team.has(serverName);
}

export function hasGroupReadCatalog(serverName: string): boolean {
    return team.has(serverName) || dingTalk.has(serverName) || serverName === 'nowledge-mem';
}

export function isGroupReadTool(serverName: string, name: string, policy?: McpRelayPolicy | null): boolean {
    const tools = serverName === 'nowledge-mem' ? memory : team.get(serverName) ?? dingTalk.get(serverName);
    return !!tools?.has(name) && (!policy?.enabled || classifyRelayTool(name, policy) === 'read');
}
