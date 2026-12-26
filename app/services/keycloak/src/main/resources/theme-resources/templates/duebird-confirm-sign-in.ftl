<#-- Without this, the shared layout prints the full address above the form. -->
<#global auth = "">
<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
  <#if section = "header">
    Sign in to Duebird
  <#elseif section = "form">
    <p id="duebird-account">You're about to sign in as <strong>${maskedEmail}</strong>.</p>
    <p>If you don't recognise this account, close this page.</p>
    <form id="duebird-confirm-sign-in" action="${url.loginAction}" method="post">
      <input class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!}" type="submit" value="Sign in"/>
    </form>
  </#if>
</@layout.registrationLayout>
