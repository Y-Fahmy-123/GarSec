{{- define "duebird-data.env" -}}
{{- $e := .Values.environment -}}
{{- if not (or (eq $e "staging") (eq $e "prod")) -}}
{{- fail "environment must be 'staging' or 'prod'" -}}
{{- end -}}
{{- $e -}}
{{- end -}}

{{/* Refuse an image that isn't pinned by digest (T-CICD-13). */}}
{{- define "duebird-data.image" -}}
{{- if not (regexMatch "^[^@]+@sha256:[0-9a-f]{64}$" .) -}}
{{- fail (printf "image %q must be pinned as name@sha256:... (T-CICD-13)" .) -}}
{{- end -}}
{{- . -}}
{{- end -}}

{{- define "duebird-data.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: ["ALL"] }
{{- end -}}

{{/* One environment variable from the duebird-app secret:
     (list "ENV_NAME" "secret-key") */}}
{{- define "duebird-data.secretEnv" -}}
- name: {{ index . 0 }}
  valueFrom: { secretKeyRef: { name: duebird-app, key: {{ index . 1 }} } }
{{- end -}}
