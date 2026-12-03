-- Set ASK_THEN_BUILD_ENABLED off and deploy a release without this feature first: older code reads an unknown status as 'ready'.
update projects set status = 'failed' where status = 'question';
alter table projects drop column if exists build_question;
