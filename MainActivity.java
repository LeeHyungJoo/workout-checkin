package kr.oww.workout;
import android.app.*;
import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.webkit.*;
import android.widget.*;
import android.view.*;
import java.io.*;
public class MainActivity extends Activity {
 WebView web;
 AppUpdater updater;
 ValueCallback<Uri[]> pending;
 static final String HOME="https://offline.invalid/";
 static final String GROUP_URL="https://ounwan-workout.prism9411.workers.dev/";
 boolean focusInviteCode;
 Button tab(LinearLayout bar,String name){
  Button b=new Button(this);b.setText(name);bar.addView(b,new LinearLayout.LayoutParams(0,-2,1));return b;
 }
 public void onCreate(Bundle state){
  super.onCreate(state);
  updater=new AppUpdater(this);
  LinearLayout root=new LinearLayout(this);root.setOrientation(1);
  root.setOnApplyWindowInsetsListener((v,i)->{v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());return i.consumeSystemWindowInsets();});
  LinearLayout bar=new LinearLayout(this);root.addView(bar);
  web=new WebView(this);root.addView(web,new LinearLayout.LayoutParams(-1,0,1));
  tab(bar,"내 운동").setOnClickListener(v->web.loadUrl(HOME));
  tab(bar,"그룹 피드").setOnClickListener(v->{focusInviteCode=false;web.loadUrl(GROUP_URL);});
  tab(bar,"그룹 참여").setOnClickListener(v->openInviteCode());
  tab(bar,"업데이트").setOnClickListener(v->updater.check(true));
  WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(true);
  web.setWebViewClient(new WebViewClient(){
   public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){return true;}
   public void onPageFinished(WebView w,String url){
    if(GROUP_URL.equals(url)){
     showGroupInvite(focusInviteCode);
     focusInviteCode=false;
    }
   }
   public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest r){
    if(HOME.equals(r.getUrl().toString()))try{return new WebResourceResponse("text/html","UTF-8",getAssets().open("index.html"));}catch(IOException e){throw new IllegalStateException(e);}
    return null;
   }
  });
  web.setWebChromeClient(new WebChromeClient(){
   public boolean onShowFileChooser(WebView w,ValueCallback<Uri[]> cb,FileChooserParams params){
    if(pending!=null)pending.onReceiveValue(null);
    pending=cb;
    Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
    String[] types=params.getAcceptTypes();
    boolean pdf=false;
    if(types!=null)for(String type:types)if(type.contains("pdf"))pdf=true;
    if(pdf){picker.setType("*/*");picker.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/jpeg","image/png","application/pdf"});}
    else picker.setType("image/*");
    startActivityForResult(picker,10);
    return true;
   }
  });
  setContentView(root);web.loadUrl(GROUP_URL);
  if(state==null)updater.check(false);
 }
 protected void onActivityResult(int code,int result,Intent data){
  super.onActivityResult(code,result,data);
  if(code==AppUpdater.INSTALL_PERMISSION_REQUEST){updater.onInstallPermissionResult();return;}
  if(code==10&&pending!=null){
   Uri u=result==RESULT_OK&&data!=null?data.getData():null;
   pending.onReceiveValue(u!=null&&"content".equals(u.getScheme())?new Uri[]{u}:null);pending=null;
  }
 }
 @Override protected void onDestroy(){if(updater!=null)updater.close();super.onDestroy();}
 void openInviteCode(){
  if(GROUP_URL.equals(web.getUrl()))showGroupInvite(true);
  else{
   focusInviteCode=true;
   web.loadUrl(GROUP_URL);
  }
 }
 void showGroupInvite(boolean focus){
  if(!GROUP_URL.equals(web.getUrl()))return;
  String script="(function(){var details=document.querySelector('details');if(details)details.open=true;";
  if(focus)script+="var joinPanel=document.getElementById('joinPanel');var createPanel=document.getElementById('createPanel');if(joinPanel)joinPanel.hidden=false;if(createPanel)createPanel.hidden=true;var input=document.getElementById('room');if(input){input.focus();input.select();}";
  web.evaluateJavascript(script+"})()",null);
 }
}